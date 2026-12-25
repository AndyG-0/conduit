import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadSecrets, saveSecrets } from "../../src/lib/secrets.js";

describe("loadSecrets", () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "conduit-secrets-test-"));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it("creates a fresh file when there is none", () => {
    const secrets = loadSecrets(dataDir);
    expect(secrets.sessionSigningKey).toMatch(/^[0-9a-f]{64}$/);
    expect(fs.existsSync(path.join(dataDir, "secrets.json"))).toBe(true);
  });

  it("fails with the fix when the file exists but can't be read", () => {
    saveSecrets(dataDir, { sessionSigningKey: "k", jellyfin: {} });
    const before = fs.readFileSync(path.join(dataDir, "secrets.json"), "utf8");
    // Tests may run as root, which ignores file modes, so fake the error the
    // `node` user gets on a root-owned volume.
    vi.spyOn(fs, "readFileSync").mockImplementation(() => {
      throw Object.assign(new Error("permission denied"), { code: "EACCES" });
    });

    expect(() => loadSecrets(dataDir)).toThrow(/EACCES.*chown/);
    vi.restoreAllMocks();
    // Nothing was overwritten.
    expect(fs.readFileSync(path.join(dataDir, "secrets.json"), "utf8")).toBe(
      before,
    );
  });
});
