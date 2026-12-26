import { $, expect } from "@wdio/globals";
import {
  E2E_TILE_NAME,
  SEEDED_TILES,
  openSettings,
  tileNames,
  waitForApp,
} from "./app.js";

// `pnpm e2e` (run.mjs) runs this after 1-launcher.e2e.ts, as a second
// `wdio run` on the same config dir: a fresh launch of the app the first spec
// set up. Run on its own, it fails.
describe("Conduit after a restart", () => {
  before(async () => {
    await waitForApp();
  });

  it("keeps the tile added before the restart", async () => {
    expect(await tileNames()).toEqual([
      ...SEEDED_TILES,
      E2E_TILE_NAME,
      "Settings",
      "Help",
    ]);
  });

  it("keeps the settings change made before the restart", async () => {
    await openSettings();
    await expect($("#screensaver-toggle")).toBeSelected();
  });
});
