import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  moveCorruptFileAside,
  readJsonFile,
  writeJsonFileAtomic,
} from "../../src/lib/json-file.js";

let dir: string;
let filePath: string;
const asIs = (value: unknown) => value;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "conduit-json-file-"));
  filePath = path.join(dir, "data.json");
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("readJsonFile", () => {
  it("reports a missing file as missing", () => {
    expect(readJsonFile(filePath, asIs)).toEqual({ kind: "missing" });
  });

  it("reports a truncated file as corrupt", () => {
    fs.writeFileSync(filePath, '{"a": ');
    expect(readJsonFile(filePath, asIs).kind).toBe("corrupt");
  });

  it("reports a file the parser rejects as corrupt", () => {
    fs.writeFileSync(filePath, "{}");
    const read = readJsonFile(filePath, () => {
      throw new Error("wrong shape");
    });
    expect(read).toMatchObject({ kind: "corrupt" });
  });

  it("throws other read errors instead of calling them missing", () => {
    vi.spyOn(fs, "readFileSync").mockImplementation(() => {
      throw Object.assign(new Error("I/O error"), { code: "EIO" });
    });
    expect(() => readJsonFile(filePath, asIs)).toThrow(/I\/O error/);
  });
});

describe("writeJsonFileAtomic", () => {
  it("replaces the file and leaves no temp file", () => {
    writeJsonFileAtomic(filePath, [1]);
    writeJsonFileAtomic(filePath, [2, 3]);
    expect(readJsonFile(filePath, asIs)).toEqual({
      kind: "ok",
      value: [2, 3],
    });
    expect(fs.readdirSync(dir)).toEqual(["data.json"]);
  });

  it("keeps the old file when the write fails", () => {
    writeJsonFileAtomic(filePath, { keep: true });
    vi.spyOn(fs, "fsyncSync").mockImplementation(() => {
      throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
    });

    expect(() => writeJsonFileAtomic(filePath, { keep: false })).toThrow(
      /disk full/,
    );
    vi.restoreAllMocks();
    expect(JSON.parse(fs.readFileSync(filePath, "utf8"))).toEqual({
      keep: true,
    });
    expect(fs.readdirSync(dir)).toEqual(["data.json"]);
  });

  it.skipIf(process.platform === "win32")(
    "applies the mode even to a file that already existed",
    () => {
      fs.writeFileSync(filePath, "{}", { mode: 0o644 });
      fs.writeFileSync(`${filePath}.tmp`, "stale", { mode: 0o644 });
      writeJsonFileAtomic(filePath, {}, 0o600);
      expect(fs.statSync(filePath).mode & 0o777).toBe(0o600);
    },
  );
});

describe("moveCorruptFileAside", () => {
  it("renames the file to a timestamped backup and warns", () => {
    fs.writeFileSync(filePath, "broken");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const backup = moveCorruptFileAside(filePath, new Error("bad"));

    expect(path.basename(backup)).toMatch(/^data\.json\.corrupt-\d{4}-/);
    expect(fs.readFileSync(backup, "utf8")).toBe("broken");
    expect(fs.existsSync(filePath)).toBe(false);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(backup));
  });
});
