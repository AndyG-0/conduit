# Native e2e smoke tests

Drives the real, built desktop app with [WebdriverIO] and
[`@wdio/tauri-service`], on macOS and Windows. The service's default
`embedded` provider runs a WebDriver server inside the app
(`tauri-plugin-wdio-webdriver`), so no external driver is needed. That's the
only free option on macOS, which has no WKWebView driver of its own.

## What's covered

`test/1-launcher.e2e.ts`, then `test/2-restart.e2e.ts` in a fresh launch:

- the app starts with the default tiles, then Settings and Help;
- arrow keys move focus between tiles;
- Settings' full-screen button enters and leaves fullscreen, and Escape
  closes Settings back to the grid;
- a settings change (the screensaver toggle) is saved;
- a tile added through the Settings form opens its webview on Enter;
- the settings change and the added tile are still there after a restart.

Not covered: playback inside streaming services (needs real accounts, and
DRM doesn't work on CI runners), gamepad input, and returning from a tile to
the grid. Once a tile's child webview is in the `main` window,
`tauri-plugin-wdio-webdriver` 2.0.0 can't find that window any more (it
lists windows with Tauri's `webview_windows()`, which leaves out a window
holding more than one webview), so the tile test runs last in its launch.

No IPC mocks: nothing these tests do reaches the network. The only page a
tile opens is one the test serves on `127.0.0.1` (`test/tile-page.ts`).

## How the app is isolated

`pnpm build:app` builds a debug binary with the test-only `e2e` cargo
feature (`src-tauri/Cargo.toml`) and `src-tauri/tauri.e2e.conf.json`. Only
that build:

- registers `tauri-plugin-wdio` and `tauri-plugin-wdio-webdriver`, and grants
  them a capability in the launcher window;
- loads `@wdio/tauri-plugin` in the frontend (`pnpm build:e2e`, see
  `src/main.ts`);
- keeps `registry.json`, `preferences.json` and tile sessions under
  `$CONDUIT_E2E_DIR` instead of the real config/data dirs
  (`src-tauri/src/paths.rs`);
- uses its own keychain service, `dev.conduit.app.e2e`
  (`src-tauri/src/secrets.rs`), so it can't see your real TMDB or Jellyfin
  keys.

The launcher window's own webview storage (a cached theme in localStorage)
isn't redirected, but the tests don't depend on it.

## Running

Needs the Rust toolchain and Tauri's OS prerequisites, as for `pnpm tauri
dev`.

```sh
pnpm -C e2e-native build:app
pnpm -C e2e-native e2e
```

`pnpm e2e` (`run.mjs`) makes a throwaway `CONDUIT_E2E_DIR` and runs the two
spec files as two separate `wdio run`s. The service launches the app once
per run, so that's what makes the second one a real restart.

[WebdriverIO]: https://webdriver.io/
[`@wdio/tauri-service`]: https://github.com/webdriverio/desktop-mobile/tree/main/packages/tauri-service
