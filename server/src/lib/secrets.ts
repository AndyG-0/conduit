import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import {
  readJsonFile,
  writeJsonFileAtomic,
  type JsonFileRead,
} from "./json-file.js";

/**
 * Every secret Conduit's server holds — the shared-passphrase hash, the
 * session-signing key, the optional global TMDB key, and per-tile Jellyfin
 * keys — lives in one plaintext-on-disk JSON file, `0600` permissions.
 *
 * This is deliberately **not encrypted at rest**: unlike the native app,
 * which has a real OS keychain to defer to, a self-hosted server has no
 * equivalent to hand secrets off to, and any key this process used to
 * encrypt the file would itself have to live somewhere readable by the same
 * process — which doesn't actually solve anything, just relocates the
 * problem. The accepted threat model is the same one `registry.json`
 * already has in the native app: a LAN-only deployment gated by the shared
 * passphrase, where anyone who can read this file already has filesystem
 * access to the host.
 */
export interface SecretsFile {
  /** scrypt hash of the shared passphrase, hex-encoded. Absent until first
   * run's setup step. */
  passphraseHash?: string;
  /** scrypt salt, hex-encoded. */
  passphraseSalt?: string;
  /** HMAC-SHA256 key used to sign session cookies, hex-encoded. Generated
   * once on first run; rotating it invalidates every outstanding session. */
  sessionSigningKey: string;
  tmdbApiKey?: string;
  /** Per-tile Jellyfin API keys, keyed by tile id. */
  jellyfin: Record<string, string>;
}

function secretsPath(dataDir: string): string {
  return path.join(dataDir, "secrets.json");
}

function newSigningKey(): string {
  return crypto.randomBytes(32).toString("hex");
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseSecrets(value: unknown): Partial<SecretsFile> {
  if (!isObject(value)) throw new Error("expected a JSON object");
  if (value.jellyfin !== undefined && !isObject(value.jellyfin)) {
    throw new Error("expected jellyfin to be an object");
  }
  return value as Partial<SecretsFile>;
}

function saveSecrets(dataDir: string, secrets: SecretsFile): void {
  fs.mkdirSync(dataDir, { recursive: true });
  writeJsonFileAtomic(secretsPath(dataDir), secrets, 0o600);
}

/**
 * Reads `secrets.json`, creating it on first run (no file yet).
 *
 * A file that exists but can't be read or parsed is never replaced: doing
 * so would silently drop the passphrase hash and every API key, and put the
 * server back on the setup screen where anyone on the LAN could pick a new
 * passphrase. It throws instead, with what to do, and the server doesn't
 * start.
 */
export function loadSecrets(dataDir: string): SecretsFile {
  fs.mkdirSync(dataDir, { recursive: true });
  const filePath = secretsPath(dataDir);
  let read: JsonFileRead<Partial<SecretsFile>>;
  try {
    read = readJsonFile(filePath, parseSecrets);
  } catch (err) {
    // A file we're not allowed to read is not a missing one. Say what to do
    // (the usual cause is a data volume from the old image, which ran as
    // root).
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "EACCES" || code === "EPERM") {
      throw new Error(
        `cannot read ${filePath} (${code}): the server runs as uid ${process.getuid?.() ?? "?"} and the data directory belongs to someone else. ` +
          `Run: docker compose run --rm --no-deps --user root --entrypoint chown server -R node:node /data ` +
          `(see "Updating" in DEPLOYMENT.md).`,
        { cause: err },
      );
    }
    throw err;
  }

  if (read.kind === "corrupt") {
    throw new Error(
      `${filePath} is not valid (${String(read.error)}). Refusing to start: ` +
        `replacing it would erase the passphrase and every API key. ` +
        `Restore it from a backup, or move it away to start over with a new passphrase ` +
        `(see "Recovering a corrupt data file" in DEPLOYMENT.md).`,
      { cause: read.error },
    );
  }

  if (read.kind === "missing") {
    const fresh: SecretsFile = {
      sessionSigningKey: newSigningKey(),
      jellyfin: {},
    };
    saveSecrets(dataDir, fresh);
    return fresh;
  }

  const parsed = read.value;
  const secrets: SecretsFile = {
    passphraseHash: parsed.passphraseHash,
    passphraseSalt: parsed.passphraseSalt,
    sessionSigningKey: parsed.sessionSigningKey ?? newSigningKey(),
    tmdbApiKey: parsed.tmdbApiKey,
    jellyfin: parsed.jellyfin ?? {},
  };
  // A generated signing key has to be kept, or every restart would log
  // everyone out.
  if (!parsed.sessionSigningKey) saveSecrets(dataDir, secrets);
  return secrets;
}

/**
 * The one owner of `secrets.json`: every read goes through its getters and
 * every change through a method that saves. A change is written to disk
 * first and only then applied in memory, so a failed write leaves both as
 * they were.
 */
export class SecretsStore {
  private secrets: SecretsFile;
  private readonly dataDir: string;

  private constructor(dataDir: string, secrets: SecretsFile) {
    this.dataDir = dataDir;
    this.secrets = secrets;
  }

  static load(dataDir: string): SecretsStore {
    return new SecretsStore(dataDir, loadSecrets(dataDir));
  }

  private update(change: (next: SecretsFile) => void): void {
    const next: SecretsFile = {
      ...this.secrets,
      jellyfin: { ...this.secrets.jellyfin },
    };
    change(next);
    saveSecrets(this.dataDir, next);
    this.secrets = next;
  }

  get sessionSigningKey(): string {
    return this.secrets.sessionSigningKey;
  }

  /** True until first-run setup has stored a passphrase hash. */
  get needsSetup(): boolean {
    return !this.secrets.passphraseHash;
  }

  /** The stored passphrase hash and salt, or `undefined` if either is
   * missing. */
  get passphrase(): { hash: string; salt: string } | undefined {
    const { passphraseHash: hash, passphraseSalt: salt } = this.secrets;
    return hash && salt ? { hash, salt } : undefined;
  }

  setPassphrase(hash: string, salt: string): void {
    this.update((next) => {
      next.passphraseHash = hash;
      next.passphraseSalt = salt;
    });
  }

  get tmdbApiKey(): string | undefined {
    return this.secrets.tmdbApiKey;
  }

  /** Sets the global TMDB key, or clears it when `apiKey` is empty. */
  setTmdbKey(apiKey: string | undefined): void {
    this.update((next) => {
      if (apiKey) next.tmdbApiKey = apiKey;
      else delete next.tmdbApiKey;
    });
  }

  jellyfinKey(tileId: string): string | undefined {
    return Object.prototype.hasOwnProperty.call(this.secrets.jellyfin, tileId)
      ? this.secrets.jellyfin[tileId]
      : undefined;
  }

  /** Sets a tile's Jellyfin key, or clears it when `apiKey` is empty. */
  setJellyfinKey(tileId: string, apiKey: string | undefined): void {
    this.update((next) => {
      if (apiKey) next.jellyfin[tileId] = apiKey;
      else delete next.jellyfin[tileId];
    });
  }

  /** Drops every secret that belongs to a deleted tile. */
  removeTile(tileId: string): void {
    if (this.jellyfinKey(tileId) === undefined) return;
    this.setJellyfinKey(tileId, undefined);
  }
}
