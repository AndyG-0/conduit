import fs from "node:fs";

/**
 * Crash-safe reads and writes for the JSON files in `DATA_DIR`
 * (`secrets.json`, `registry.json`, `preferences.json`). Same rules as
 * `src-tauri/src/json_store.rs`:
 *
 * - A save never leaves a half-written file: it writes a temp file next to
 *   the target, flushes it to disk, then renames it over the target.
 * - Only a missing file means "no data yet". A file that exists but doesn't
 *   parse is reported as corrupt, so the caller can keep it instead of
 *   starting over on top of it. Any other read error (permissions, I/O) is
 *   thrown as is.
 */
export type JsonFileRead<T> =
  | { kind: "missing" }
  | { kind: "ok"; value: T }
  | { kind: "corrupt"; error: unknown };

/**
 * Reads and parses `filePath`. `parse` turns the decoded JSON into `T` and
 * throws if it has the wrong shape; that counts as corrupt too.
 */
export function readJsonFile<T>(
  filePath: string,
  parse: (value: unknown) => T,
): JsonFileRead<T> {
  let contents: string;
  try {
    contents = fs.readFileSync(filePath, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return { kind: "missing" };
    }
    throw err;
  }
  try {
    return { kind: "ok", value: parse(JSON.parse(contents)) };
  } catch (error) {
    return { kind: "corrupt", error };
  }
}

/**
 * Renames a corrupt file to `<name>.corrupt-<timestamp>` so the next save
 * can't overwrite what may be the user's only copy, and logs where it went.
 * Returns the backup path.
 */
export function moveCorruptFileAside(filePath: string, error: unknown): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupPath = `${filePath}.corrupt-${stamp}`;
  fs.renameSync(filePath, backupPath);
  console.warn(
    `${filePath} could not be parsed (${String(error)}); moved it to ${backupPath} and starting from defaults.`,
  );
  return backupPath;
}

/**
 * Writes `value` as pretty JSON to `filePath` via a temp file, `fsync` and
 * `rename`, so a crash mid-write leaves either the old file or the new one.
 * `mode` (e.g. `0o600` for secrets) is applied to the new file every time,
 * not only when it is first created.
 */
export function writeJsonFileAtomic(
  filePath: string,
  value: unknown,
  mode?: number,
): void {
  const tmpPath = `${filePath}.tmp`;
  try {
    const fd = fs.openSync(tmpPath, "w", mode);
    try {
      if (mode !== undefined) fs.fchmodSync(fd, mode);
      fs.writeFileSync(fd, JSON.stringify(value, null, 2));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    fs.rmSync(tmpPath, { force: true });
    throw err;
  }
}
