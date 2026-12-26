import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadSecrets, SecretsStore } from "../../src/lib/secrets.js";

let dataDir: string;
let filePath: string;

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "conduit-secrets-test-"));
  filePath = path.join(dataDir, "secrets.json");
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function onDisk(): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<
    string,
    unknown
  >;
}

describe("loadSecrets", () => {
  it("creates a fresh 0600 file when there is none", () => {
    const secrets = loadSecrets(dataDir);
    expect(secrets.sessionSigningKey).toMatch(/^[0-9a-f]{64}$/);
    expect(onDisk().sessionSigningKey).toBe(secrets.sessionSigningKey);
    if (process.platform !== "win32") {
      expect(fs.statSync(filePath).mode & 0o777).toBe(0o600);
    }
  });

  it("fails with the fix when the file exists but can't be read", () => {
    fs.writeFileSync(filePath, '{"sessionSigningKey": "k", "jellyfin": {}}');
    const before = fs.readFileSync(filePath, "utf8");
    // Tests may run as root, which ignores file modes, so fake the error the
    // `node` user gets on a root-owned volume.
    vi.spyOn(fs, "readFileSync").mockImplementation(() => {
      throw Object.assign(new Error("permission denied"), { code: "EACCES" });
    });

    expect(() => loadSecrets(dataDir)).toThrow(/EACCES.*chown/);
    vi.restoreAllMocks();
    // Nothing was overwritten.
    expect(fs.readFileSync(filePath, "utf8")).toBe(before);
  });

  it.each([
    ["truncated", '{"passphraseHash": "abc", "sessionSig'],
    ["not an object", '["abc"]'],
    ["a bad jellyfin map", '{"sessionSigningKey": "k", "jellyfin": "x"}'],
  ])("refuses to start on a %s file and leaves it alone", (_label, corrupt) => {
    fs.writeFileSync(filePath, corrupt);

    expect(() => loadSecrets(dataDir)).toThrow(
      /secrets\.json is not valid.*Refusing to start.*DEPLOYMENT\.md/,
    );
    expect(fs.readFileSync(filePath, "utf8")).toBe(corrupt);
    expect(fs.readdirSync(dataDir)).toEqual(["secrets.json"]);
  });

  it("keeps a signing key it had to generate", () => {
    fs.writeFileSync(
      filePath,
      '{"passphraseHash": "h", "passphraseSalt": "s"}',
    );
    const secrets = loadSecrets(dataDir);
    expect(onDisk()).toMatchObject({
      passphraseHash: "h",
      sessionSigningKey: secrets.sessionSigningKey,
    });
    expect(loadSecrets(dataDir).sessionSigningKey).toBe(
      secrets.sessionSigningKey,
    );
  });
});

describe("SecretsStore", () => {
  it("saves every change to disk", () => {
    const store = SecretsStore.load(dataDir);
    expect(store.needsSetup).toBe(true);
    expect(store.passphrase).toBeUndefined();

    store.setPassphrase("hash", "salt");
    store.setTmdbKey("tmdb");
    store.setJellyfinKey("jelly", "jkey");
    expect(onDisk()).toMatchObject({
      passphraseHash: "hash",
      passphraseSalt: "salt",
      tmdbApiKey: "tmdb",
      jellyfin: { jelly: "jkey" },
    });

    const reloaded = SecretsStore.load(dataDir);
    expect(reloaded.needsSetup).toBe(false);
    expect(reloaded.passphrase).toEqual({ hash: "hash", salt: "salt" });
    expect(reloaded.tmdbApiKey).toBe("tmdb");
    expect(reloaded.jellyfinKey("jelly")).toBe("jkey");
    expect(reloaded.sessionSigningKey).toBe(store.sessionSigningKey);
  });

  it("clears keys and drops a removed tile's secrets", () => {
    const store = SecretsStore.load(dataDir);
    store.setTmdbKey("tmdb");
    store.setJellyfinKey("a", "ka");
    store.setJellyfinKey("b", "kb");

    store.setTmdbKey(undefined);
    store.removeTile("a");
    store.removeTile("never-had-one");

    expect(store.tmdbApiKey).toBeUndefined();
    expect(store.jellyfinKey("a")).toBeUndefined();
    expect(store.jellyfinKey("b")).toBe("kb");
    expect(onDisk()).not.toHaveProperty("tmdbApiKey");
    expect(onDisk().jellyfin).toEqual({ b: "kb" });
  });

  it("doesn't treat inherited object keys as a Jellyfin key", () => {
    const store = SecretsStore.load(dataDir);
    expect(store.jellyfinKey("constructor")).toBeUndefined();
  });

  it("leaves memory unchanged when a save fails", () => {
    const store = SecretsStore.load(dataDir);
    vi.spyOn(fs, "renameSync").mockImplementation(() => {
      throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
    });

    expect(() => store.setTmdbKey("tmdb")).toThrow(/disk full/);
    expect(store.tmdbApiKey).toBeUndefined();
    vi.restoreAllMocks();
    expect(onDisk()).not.toHaveProperty("tmdbApiKey");
    expect(fs.existsSync(`${filePath}.tmp`)).toBe(false);
  });
});
