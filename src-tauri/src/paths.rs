//! Where Conduit keeps its files on disk: `registry.json` and
//! `preferences.json` under the config dir, each tile's webview session
//! partition under the data dir.
//!
//! Builds with the test-only `e2e` cargo feature (the native e2e suite in
//! `e2e-native/`) honour [`E2E_DIR_ENV`] instead, so a test run starts from
//! an empty, throwaway directory and never reads or overwrites a real
//! install's tiles and settings. Without that feature the variable is never
//! read, so a shipped build can't be pointed somewhere else.

use std::ffi::OsString;
use std::path::PathBuf;

use tauri::{AppHandle, Manager, Runtime};

/// Environment variable naming the directory an `e2e` build keeps all of
/// its files in (`config/` and `data/` below it).
pub const E2E_DIR_ENV: &str = "CONDUIT_E2E_DIR";

pub fn config_dir<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<PathBuf> {
    match e2e_dir() {
        Some(dir) => Ok(dir.join("config")),
        None => app.path().app_config_dir(),
    }
}

pub fn data_dir<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<PathBuf> {
    match e2e_dir() {
        Some(dir) => Ok(dir.join("data")),
        None => app.path().app_data_dir(),
    }
}

/// The [`E2E_DIR_ENV`] override, or `None` in any build without the `e2e`
/// feature.
fn e2e_dir() -> Option<PathBuf> {
    if cfg!(feature = "e2e") {
        non_empty_path(std::env::var_os(E2E_DIR_ENV))
    } else {
        None
    }
}

/// An unset or empty variable means "no override", rather than resolving
/// files relative to the current directory.
fn non_empty_path(value: Option<OsString>) -> Option<PathBuf> {
    value.filter(|v| !v.is_empty()).map(PathBuf::from)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unset_or_empty_override_is_ignored() {
        assert_eq!(non_empty_path(None), None);
        assert_eq!(non_empty_path(Some(OsString::new())), None);
    }

    #[test]
    fn set_override_is_used_as_is() {
        assert_eq!(
            non_empty_path(Some(OsString::from("/tmp/conduit-e2e"))),
            Some(PathBuf::from("/tmp/conduit-e2e"))
        );
    }

    // The guarantee that matters for shipped builds: without the `e2e`
    // feature the variable has no effect. Setting it here can't disturb the
    // other tests in this binary for the same reason.
    #[cfg(not(feature = "e2e"))]
    #[test]
    fn override_is_ignored_without_e2e_feature() {
        std::env::set_var(E2E_DIR_ENV, "/tmp/conduit-e2e");
        let dir = e2e_dir();
        std::env::remove_var(E2E_DIR_ENV);
        assert_eq!(dir, None);
    }
}
