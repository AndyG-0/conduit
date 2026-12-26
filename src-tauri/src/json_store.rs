//! Crash-safe reads and writes for the JSON files Conduit keeps in its app
//! config directory (`registry.json`, `preferences.json`).
//!
//! Two rules: a save never leaves a half-written file behind (write a temp
//! file, flush it, rename it over the old one), and a file that exists but
//! doesn't parse is moved aside rather than treated as a first run, so the
//! next save can't overwrite what may be the user's only copy.

use std::ffi::OsString;
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::de::DeserializeOwned;

/// What `read_json` found at a path.
pub enum ReadJson<T> {
    /// No file yet: a first run.
    Missing,
    /// The file parsed. `raw` is its text, for one-time migrations that need
    /// fields `T` no longer declares.
    Parsed { value: T, raw: String },
    /// The file existed but didn't parse. It has already been renamed to
    /// `<name>.corrupt-<unix seconds>` next to the original.
    Corrupt,
}

/// Reads and parses `path`. Only a missing file counts as "no data"; any
/// other read error (permissions, I/O) is returned as is, so the caller
/// fails instead of starting over on top of the user's file.
pub fn read_json<T: DeserializeOwned>(path: &Path) -> io::Result<ReadJson<T>> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(ReadJson::Missing),
        Err(e) => return Err(e),
    };
    match serde_json::from_slice(&bytes) {
        Ok(value) => Ok(ReadJson::Parsed {
            value,
            raw: String::from_utf8_lossy(&bytes).into_owned(),
        }),
        Err(err) => {
            let backup = back_up_corrupt(path)?;
            eprintln!(
                "[config] {} did not parse ({err}); moved it to {}, using defaults",
                path.display(),
                backup.display()
            );
            Ok(ReadJson::Corrupt)
        }
    }
}

/// Writes `contents` to `path` so a crash mid-write leaves either the old
/// file or the new one, never a truncated mix: write a sibling temp file,
/// flush it to disk, then rename it over `path` (atomic on one filesystem,
/// and `rename` replaces an existing file on Windows too).
pub fn write_atomic(path: &Path, contents: &[u8]) -> io::Result<()> {
    let tmp = sibling(path, ".tmp");
    let result = write_then_rename(&tmp, path, contents);
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

fn write_then_rename(tmp: &Path, path: &Path, contents: &[u8]) -> io::Result<()> {
    let mut file = fs::File::create(tmp)?;
    file.write_all(contents)?;
    file.sync_all()?;
    drop(file);
    fs::rename(tmp, path)
}

fn back_up_corrupt(path: &Path) -> io::Result<PathBuf> {
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let backup = sibling(path, &format!(".corrupt-{stamp}"));
    fs::rename(path, &backup)?;
    Ok(backup)
}

/// `path` with `suffix` appended to its file name (`a.json` -> `a.json.tmp`).
fn sibling(path: &Path, suffix: &str) -> PathBuf {
    let mut name: OsString = path.file_name().unwrap_or_default().to_os_string();
    name.push(suffix);
    path.with_file_name(name)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A fresh, empty directory per test (no `tempfile` dependency).
    fn test_dir(name: &str) -> PathBuf {
        let name = format!("conduit-json-store-{}-{name}", std::process::id());
        let dir = std::env::temp_dir().join(name);
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn file_names(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn missing_file_reads_as_missing() {
        let dir = test_dir("missing");
        let read = read_json::<Vec<u32>>(&dir.join("data.json")).unwrap();
        assert!(matches!(read, ReadJson::Missing));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn write_atomic_round_trips_and_leaves_no_temp_file() {
        let dir = test_dir("round-trip");
        let path = dir.join("data.json");
        write_atomic(&path, b"[1, 2]").unwrap();
        write_atomic(&path, b"[3]").unwrap();

        match read_json::<Vec<u32>>(&path).unwrap() {
            ReadJson::Parsed { value, raw } => {
                assert_eq!(value, vec![3]);
                assert_eq!(raw, "[3]");
            }
            _ => panic!("expected the file to parse"),
        }
        assert_eq!(file_names(&dir), vec!["data.json".to_string()]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn truncated_file_is_moved_aside_not_lost() {
        let dir = test_dir("corrupt");
        let path = dir.join("data.json");
        fs::write(&path, "[1, 2").unwrap();

        let read = read_json::<Vec<u32>>(&path).unwrap();
        assert!(matches!(read, ReadJson::Corrupt));
        assert!(!path.exists());

        let names = file_names(&dir);
        assert_eq!(names.len(), 1);
        assert!(names[0].starts_with("data.json.corrupt-"), "{names:?}");
        let backup = fs::read_to_string(dir.join(&names[0])).unwrap();
        assert_eq!(backup, "[1, 2");
        let _ = fs::remove_dir_all(&dir);
    }
}
