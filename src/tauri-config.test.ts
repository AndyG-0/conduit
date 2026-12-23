import { describe, expect, it } from "vitest";
import tauriConf from "../src-tauri/tauri.conf.json";

// The shipped bundle is built from this file. A `REPLACE_ME` left in it
// (e.g. the old placeholder updater endpoint/pubkey) means a release ships
// with config that can't work, so fail the build instead.
describe("src-tauri/tauri.conf.json", () => {
  it("contains no REPLACE_ME placeholders", () => {
    expect(JSON.stringify(tauriConf)).not.toMatch(/REPLACE_ME/);
  });
});
