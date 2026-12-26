import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PreferencesStore } from "../../src/lib/preferences.js";
import { SecretsStore } from "../../src/lib/secrets.js";

let dataDir: string;
let filePath: string;

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "conduit-prefs-test-"));
  filePath = path.join(dataDir, "preferences.json");
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe("PreferencesStore", () => {
  it("starts from defaults and persists changes", () => {
    const secrets = SecretsStore.load(dataDir);
    const prefs = PreferencesStore.load(dataDir, secrets);
    expect(prefs.view()).toEqual({
      screensaver_enabled: false,
      theme: "system",
      tmdb_api_key_set: false,
    });

    prefs.setTheme("dark");
    secrets.setTmdbKey("tmdb");
    expect(PreferencesStore.load(dataDir, secrets).view()).toEqual({
      screensaver_enabled: false,
      theme: "dark",
      tmdb_api_key_set: true,
    });
  });

  it("moves a corrupt preferences.json aside and uses defaults", () => {
    const corrupt = '{"screensaver_enabled": true, "theme": "da';
    fs.writeFileSync(filePath, corrupt);
    vi.spyOn(console, "warn").mockImplementation(() => {});

    const prefs = PreferencesStore.load(dataDir, SecretsStore.load(dataDir));
    expect(prefs.view().screensaver_enabled).toBe(false);

    const backups = fs
      .readdirSync(dataDir)
      .filter((f) => f.startsWith("preferences.json.corrupt-"));
    expect(backups).toHaveLength(1);
    expect(fs.readFileSync(path.join(dataDir, backups[0]!), "utf8")).toBe(
      corrupt,
    );
    expect(console.warn).toHaveBeenCalled();
  });
});
