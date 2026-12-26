import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  Registry,
  defaultSeed,
  migrateSeedUrls,
} from "../../src/lib/registry.js";
import { NotFoundError, ValidationError } from "../../src/lib/errors.js";
import { SecretsStore } from "../../src/lib/secrets.js";
import type { AppTileInput } from "@conduit/shared";

function emptySecrets(): SecretsStore {
  return SecretsStore.load(dataDir);
}

function input(name: string, base_url: string): AppTileInput {
  return { name, base_url, icon_slug: null };
}

let dataDir: string;

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "conduit-registry-"));
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

/** Loads a registry with no seed data — mirrors the Rust tests' bare
 * `Registry { tiles: vec![] }` fixture, since `Registry.load` otherwise
 * always seeds a brand-new data dir with `defaultSeed()`. */
function loadEmpty(secrets: SecretsStore): Registry {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, "registry.json"), "[]");
  return Registry.load(dataDir, secrets);
}

describe("defaultSeed", () => {
  it("has unique ids", () => {
    const ids = defaultSeed().map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("round-trips through JSON", () => {
    const seed = defaultSeed();
    const back = JSON.parse(JSON.stringify(seed));
    expect(back).toEqual(seed);
  });
});

describe("migrateSeedUrls", () => {
  it("updates a tile still on the old ESPN default", () => {
    const tiles = defaultSeed();
    const espn = tiles.find((t) => t.id === "espn")!;
    espn.base_url = "https://www.espn.com/";
    expect(migrateSeedUrls(tiles)).toBe(true);
    expect(tiles.find((t) => t.id === "espn")!.base_url).toBe(
      defaultSeed().find((t) => t.id === "espn")!.base_url,
    );
  });

  it("leaves a user-edited ESPN URL alone", () => {
    const tiles = defaultSeed();
    const espn = tiles.find((t) => t.id === "espn")!;
    espn.base_url = "https://www.espn.com/nfl/";
    expect(migrateSeedUrls(tiles)).toBe(false);
    expect(tiles.find((t) => t.id === "espn")!.base_url).toBe(
      "https://www.espn.com/nfl/",
    );
  });

  it("is a no-op on a fresh seed", () => {
    const tiles = defaultSeed();
    expect(migrateSeedUrls(tiles)).toBe(false);
    expect(tiles).toEqual(defaultSeed());
  });
});

describe("Registry", () => {
  it("seeds a fresh registry with defaultSeed and persists it", () => {
    const registry = Registry.load(dataDir, emptySecrets());
    expect(registry.list().length).toBe(defaultSeed().length);
    expect(fs.existsSync(path.join(dataDir, "registry.json"))).toBe(true);
  });

  it.each([
    ["truncated", '[{"id": "mine", "name": "Mine"'],
    ["the wrong shape", '{"id": "mine"}'],
  ])(
    "moves a %s registry.json aside instead of overwriting it",
    (_label, corrupt) => {
      const filePath = path.join(dataDir, "registry.json");
      fs.writeFileSync(filePath, corrupt);
      vi.spyOn(console, "warn").mockImplementation(() => {});

      const registry = Registry.load(dataDir, emptySecrets());
      expect(registry.list().length).toBe(defaultSeed().length);

      const backups = fs
        .readdirSync(dataDir)
        .filter((f) => f.startsWith("registry.json.corrupt-"));
      expect(backups).toHaveLength(1);
      expect(fs.readFileSync(path.join(dataDir, backups[0]!), "utf8")).toBe(
        corrupt,
      );
      expect(console.warn).toHaveBeenCalledWith(
        expect.stringContaining(backups[0]!),
      );
      // The fresh seed was written in its place, through the temp file.
      expect(JSON.parse(fs.readFileSync(filePath, "utf8"))).toEqual(
        defaultSeed(),
      );
      expect(fs.existsSync(`${filePath}.tmp`)).toBe(false);
    },
  );

  it("fails instead of re-seeding when registry.json can't be read", () => {
    const secrets = emptySecrets();
    const filePath = path.join(dataDir, "registry.json");
    fs.writeFileSync(filePath, "[]");
    vi.spyOn(fs, "readFileSync").mockImplementation(() => {
      throw Object.assign(new Error("permission denied"), { code: "EACCES" });
    });

    expect(() => Registry.load(dataDir, secrets)).toThrow(/permission denied/);
    vi.restoreAllMocks();
    expect(fs.readFileSync(filePath, "utf8")).toBe("[]");
  });

  it("rejects empty required fields", () => {
    const registry = loadEmpty(emptySecrets());
    expect(() => registry.add(input("", "https://example.com/"))).toThrow();
    expect(() => registry.add(input("Name", ""))).toThrow();
    expect(() => registry.add(input("Name", "not a url"))).toThrow();
  });

  it("assigns a slugified unique id and persists", () => {
    const registry = loadEmpty(emptySecrets());
    const tile = registry.add(input("My Service", "https://example.com/"));
    expect(tile.id).toBe("my-service");

    const reloaded = Registry.load(dataDir, emptySecrets());
    expect(reloaded.get("my-service")?.name).toBe("My Service");
  });

  it("deduplicates slug collisions", () => {
    const registry = loadEmpty(emptySecrets());
    registry.add(input("Test", "https://example.com/"));
    const second = registry.add(input("Test", "https://example.com/"));
    expect(second.id).toBe("test-2");
  });

  it("rejects invalid input with a ValidationError", () => {
    const registry = loadEmpty(emptySecrets());
    expect(() => registry.add(input("", "https://example.com/"))).toThrow(
      ValidationError,
    );
    expect(() => registry.reorder(["nonexistent"])).toThrow(ValidationError);
  });

  it("rejects updating an unknown id", () => {
    const registry = loadEmpty(emptySecrets());
    expect(() =>
      registry.update("nonexistent", input("Name", "https://example.com/")),
    ).toThrow(NotFoundError);
  });

  it("rejects removing an unknown id and removes a known one", () => {
    const registry = loadEmpty(emptySecrets());
    const tile = registry.add(input("My Service", "https://example.com/"));
    expect(() => registry.remove("nonexistent")).toThrow(NotFoundError);
    expect(() => registry.remove(tile.id)).not.toThrow();
    expect(registry.get(tile.id)).toBeUndefined();
  });

  function seedThree(registry: Registry): string[] {
    return ["One", "Two", "Three"].map(
      (name) => registry.add(input(name, "https://example.com/")).id,
    );
  }

  it("persists a new order and round-trips through registry.json", () => {
    const registry = loadEmpty(emptySecrets());
    const ids = seedThree(registry);
    const permuted = [ids[2]!, ids[0]!, ids[1]!];

    registry.reorder(permuted);
    expect(registry.list().map((t) => t.id)).toEqual(permuted);

    const reloaded = Registry.load(dataDir, emptySecrets());
    expect(reloaded.list().map((t) => t.id)).toEqual(permuted);
  });

  it("rejects a reorder missing an id", () => {
    const registry = loadEmpty(emptySecrets());
    const ids = seedThree(registry);
    expect(() => registry.reorder([ids[0]!, ids[1]!])).toThrow();
  });

  it("rejects a reorder with an unknown id", () => {
    const registry = loadEmpty(emptySecrets());
    const ids = seedThree(registry);
    expect(() => registry.reorder([ids[0]!, ids[1]!, "nonexistent"])).toThrow();
  });

  it("rejects a reorder with a duplicate id", () => {
    const registry = loadEmpty(emptySecrets());
    const ids = seedThree(registry);
    expect(() => registry.reorder([ids[0]!, ids[0]!, ids[1]!])).toThrow();
  });

  it("migrates a tile still on the old ESPN default on load, and persists it", () => {
    fs.mkdirSync(dataDir, { recursive: true });
    const seed = defaultSeed();
    const espn = seed.find((t) => t.id === "espn")!;
    espn.base_url = "https://www.espn.com/";
    fs.writeFileSync(path.join(dataDir, "registry.json"), JSON.stringify(seed));

    const registry = Registry.load(dataDir, emptySecrets());
    const expected = defaultSeed().find((t) => t.id === "espn")!.base_url;
    expect(registry.get("espn")?.base_url).toBe(expected);

    const onDisk = JSON.parse(
      fs.readFileSync(path.join(dataDir, "registry.json"), "utf8"),
    ) as { id: string; base_url: string }[];
    expect(onDisk.find((t) => t.id === "espn")?.base_url).toBe(expected);
  });

  it("reflects jellyfin_api_key_set from the secrets file", () => {
    const secrets = emptySecrets();
    const registry = loadEmpty(secrets);
    const tile = registry.add(input("Jellyfin", "https://example.com/"));
    expect(
      registry.list().find((t) => t.id === tile.id)?.jellyfin_api_key_set,
    ).toBe(false);
    secrets.setJellyfinKey(tile.id, "some-key");
    expect(
      registry.list().find((t) => t.id === tile.id)?.jellyfin_api_key_set,
    ).toBe(true);
  });
});
