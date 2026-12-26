import { $, browser } from "@wdio/globals";

/** `default_seed()` in src-tauri/src/app_config.rs, in order. */
export const SEEDED_TILES = [
  "Netflix",
  "Hulu",
  "Disney+",
  "Paramount+",
  "Peacock",
  "Tubi",
  "ESPN",
  "YouTube TV",
  "Sling TV",
  "HBO Max",
  "Prime Video",
  "Apple TV+",
];

/** The tile the first spec adds, pointing at `startTilePage()`. */
export const E2E_TILE_NAME = "E2E test page";
/** `slugify(E2E_TILE_NAME)` in src-tauri/src/app_config.rs. */
export const E2E_TILE_ID = "e2e-test-page";

/**
 * Waits until the app's window is ready to drive: the grid has rendered, and
 * `@wdio/tauri-plugin` (loaded by `pnpm build:e2e` builds, see src/main.ts)
 * has initialised so `browser.tauri.*` works.
 */
export async function waitForApp(): Promise<void> {
  await $("#grid .tile", { strict: false }).waitForExist({ timeout: 30_000 });
  await browser.waitUntil(() => browser.execute(() => "wdioTauri" in window), {
    timeoutMsg: "@wdio/tauri-plugin never initialised in the app",
  });
  // Pin the session to the launcher's window. A tile's webview takes focus
  // when it opens, and the service would otherwise follow focus.
  await browser.tauri.switchWindow("main");
}

export function tileNames(): Promise<string[]> {
  return browser.execute(() =>
    Array.from(
      document.querySelectorAll("#grid .tile .tile-name"),
      (el) => el.textContent ?? "",
    ),
  );
}

export function focusedTileId(): Promise<string | null> {
  return browser.execute(() => {
    const active = document.activeElement;
    return active instanceof HTMLElement
      ? (active.dataset.tileId ?? null)
      : null;
  });
}

export async function expectFocusOn(id: string): Promise<void> {
  await browser.waitUntil(async () => (await focusedTileId()) === id, {
    timeoutMsg: `keyboard focus never reached tile "${id}"`,
  });
}

export async function openSettings(): Promise<void> {
  await $('#grid [data-tile-id="__settings__"]').click();
  try {
    await $("#settings-close").waitForDisplayed();
  } catch (error) {
    throw new Error(
      `${String(error)}\nSettings never rendered: ${await settingsDiagnostics()}`,
      { cause: error },
    );
  }
}

/** The commands `renderSettings()` (src/settings-view.ts) waits on. */
const SETTINGS_COMMANDS = [
  "list_apps",
  "plugin:autostart|is_enabled",
  "get_preferences",
  "is_fullscreen",
];

/**
 * What the page and each of Settings' commands report, for the error when
 * Settings doesn't render: a command that rejects or never answers would
 * otherwise leave nothing but a timeout on `#settings-close`.
 */
async function settingsDiagnostics(): Promise<string> {
  const page = await browser.execute(() => ({
    gridHidden: document.querySelector<HTMLElement>("#grid")?.hidden,
    settingsHidden: document.querySelector<HTMLElement>("#settings")?.hidden,
    settingsHtmlLength: document.querySelector("#settings")?.innerHTML.length,
  }));
  const commands = await browser.tauri.execute(
    ({ core }, names) =>
      Promise.all(
        (names as string[]).map((name) =>
          Promise.race([
            core.invoke(name).then(
              (value) => `${name}: ok ${JSON.stringify(value).slice(0, 80)}`,
              (err: unknown) => `${name}: rejected ${String(err)}`,
            ),
            new Promise<string>((done) =>
              setTimeout(() => done(`${name}: no answer in 5s`), 5_000),
            ),
          ]),
        ),
      ),
    SETTINGS_COMMANDS,
  );
  return JSON.stringify({ page, commands });
}

export async function isFullscreen(): Promise<boolean> {
  return (await browser.tauri.execute(({ core }) =>
    core.invoke("is_fullscreen"),
  )) as boolean;
}
