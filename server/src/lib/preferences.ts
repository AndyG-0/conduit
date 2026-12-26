import fs from "node:fs";
import path from "node:path";
import type { Preferences, ThemeSetting } from "@conduit/shared";
import {
  moveCorruptFileAside,
  readJsonFile,
  writeJsonFileAtomic,
} from "./json-file.js";
import type { SecretsStore } from "./secrets.js";

interface StoredPreferences {
  screensaver_enabled: boolean;
  theme: ThemeSetting;
}

function defaultPreferences(): StoredPreferences {
  return { screensaver_enabled: false, theme: "system" };
}

function preferencesPath(dataDir: string): string {
  return path.join(dataDir, "preferences.json");
}

function parsePreferences(value: unknown): Partial<StoredPreferences> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("expected a JSON object");
  }
  return value as Partial<StoredPreferences>;
}

/** App-wide, non-secret user preferences. TS port of `Preferences` in
 * `src-tauri/src/preferences.rs`. */
export class PreferencesStore {
  private prefs: StoredPreferences;
  private readonly dataDir: string;
  private readonly secrets: SecretsStore;

  private constructor(
    dataDir: string,
    secrets: SecretsStore,
    prefs: StoredPreferences,
  ) {
    this.dataDir = dataDir;
    this.secrets = secrets;
    this.prefs = prefs;
  }

  /** Loads `preferences.json`. A missing file means defaults; a corrupt one
   * is moved aside as `preferences.json.corrupt-<time>` first. */
  static load(dataDir: string, secrets: SecretsStore): PreferencesStore {
    fs.mkdirSync(dataDir, { recursive: true });
    const filePath = preferencesPath(dataDir);
    const read = readJsonFile(filePath, parsePreferences);
    if (read.kind === "ok") {
      return new PreferencesStore(dataDir, secrets, {
        screensaver_enabled: read.value.screensaver_enabled ?? false,
        theme: read.value.theme ?? "system",
      });
    }
    if (read.kind === "corrupt") {
      moveCorruptFileAside(filePath, read.error);
    }
    return new PreferencesStore(dataDir, secrets, defaultPreferences());
  }

  private save(): void {
    writeJsonFileAtomic(preferencesPath(this.dataDir), this.prefs);
  }

  view(): Preferences {
    return {
      ...this.prefs,
      tmdb_api_key_set: Boolean(this.secrets.tmdbApiKey),
    };
  }

  setScreensaverEnabled(enabled: boolean): Preferences {
    this.prefs.screensaver_enabled = enabled;
    this.save();
    return this.view();
  }

  setTheme(theme: ThemeSetting): Preferences {
    this.prefs.theme = theme;
    this.save();
    return this.view();
  }
}
