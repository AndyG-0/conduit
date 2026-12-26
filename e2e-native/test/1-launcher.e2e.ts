import { $, browser, expect } from "@wdio/globals";
import {
  E2E_TILE_ID,
  E2E_TILE_NAME,
  SEEDED_TILES,
  expectFocusOn,
  focusedTileId,
  isFullscreen,
  openSettings,
  tileNames,
  waitForApp,
} from "./app.js";
import { startTilePage, type TilePage } from "./tile-page.js";

// No IPC mocks: with an empty config dir and its own keychain service (see
// src-tauri/src/paths.rs and secrets.rs) nothing this spec does calls out to
// the network. The only page any tile loads is `startTilePage()`'s.
describe("Conduit launcher", () => {
  let tilePage: TilePage;

  before(async () => {
    tilePage = await startTilePage();
    await waitForApp();
  });

  after(async () => {
    await tilePage?.close();
  });

  it("starts with the default tiles, then Settings and Help", async () => {
    await browser.waitUntil(
      async () => (await tileNames()).length === SEEDED_TILES.length + 2,
      { timeoutMsg: "the grid never rendered every default tile" },
    );
    expect(await tileNames()).toEqual([...SEEDED_TILES, "Settings", "Help"]);
  });

  it("moves focus between tiles with the arrow keys", async () => {
    await expectFocusOn("netflix");

    await browser.keys("ArrowRight");
    await expectFocusOn("hulu");
    await browser.keys("ArrowLeft");
    await expectFocusOn("netflix");

    await browser.keys("ArrowDown");
    await browser.waitUntil(
      async () => !["netflix", null].includes(await focusedTileId()),
      { timeoutMsg: "ArrowDown didn't move focus to the next row" },
    );
    await browser.keys("ArrowUp");
    await expectFocusOn("netflix");
  });

  it("goes fullscreen and back, and Escape closes Settings", async () => {
    await openSettings();
    const toggle = $("#fullscreen-toggle");
    await expect(toggle).toHaveText("Enter full screen");

    await toggle.click();
    await expect(toggle).toHaveText("Exit full screen");
    // macOS animates into fullscreen; toggling back before it lands would
    // read the old state and go fullscreen again.
    await browser.waitUntil(isFullscreen, {
      timeout: 15_000,
      timeoutMsg: "the window never went fullscreen",
    });

    await toggle.click();
    await expect(toggle).toHaveText("Enter full screen");
    await browser.waitUntil(async () => !(await isFullscreen()), {
      timeout: 15_000,
      timeoutMsg: "the window never left fullscreen",
    });

    await browser.keys("Escape");
    await expect($("#settings")).not.toBeDisplayed();
    await expect($("#grid")).toBeDisplayed();
    await expectFocusOn("netflix");
  });

  it("saves a settings change", async () => {
    await openSettings();
    const screensaver = $("#screensaver-toggle");
    await expect(screensaver).not.toBeSelected();
    await screensaver.click();
    // Persisted by `set_screensaver_enabled`; 2-restart.e2e.ts checks it
    // survives a relaunch.
    await browser.waitUntil(
      async () => {
        const prefs = (await browser.tauri.execute(({ core }) =>
          core.invoke("get_preferences"),
        )) as { screensaver_enabled: boolean };
        return prefs.screensaver_enabled;
      },
      { timeoutMsg: "the screensaver setting was never saved" },
    );
    await browser.keys("Escape");
    await expect($("#grid")).toBeDisplayed();
  });

  // Keep this test last. A tile opens as a child webview of the `main`
  // window, and then tauri-plugin-wdio-webdriver (2.0.0) can no longer see
  // `main`: it looks windows up with `webview_windows()`, which leaves out any
  // window holding more than one webview. Every WebDriver command after this
  // fails with "no such window", so nothing here can check the return to the
  // grid. The tile's webview lives until the app quits, so this lasts for the
  // rest of this launch; 2-restart.e2e.ts runs in a fresh one.
  it("opens a tile's webview with Enter", async () => {
    // Added through the Settings form, pointing at the local test page.
    await openSettings();
    await $("#tile-form input[name=name]").setValue(E2E_TILE_NAME);
    await $("#tile-form input[name=base_url]").setValue(tilePage.url);
    await $('#tile-form button[type="submit"]').click();
    await expect(
      $(`#settings .settings-row[data-id="${E2E_TILE_ID}"]`),
    ).toBeExisting();
    await browser.keys("Escape");
    await $(`#grid [data-tile-id="${E2E_TILE_ID}"]`).waitForExist();

    await browser.execute((id) => {
      document
        .querySelector<HTMLElement>(`#grid [data-tile-id="${id}"]`)
        ?.focus();
    }, E2E_TILE_ID);
    await expectFocusOn(E2E_TILE_ID);
    await browser.keys("Enter");
    await tilePage.waitForWebviewLoad(30_000);
  });
});
