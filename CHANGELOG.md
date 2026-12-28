# Changelog

All notable changes to Conduit are documented here. Format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); this project uses
[Semantic Versioning](https://semver.org/).

Releases after 0.2.1 have their notes on the
[GitHub Releases](https://github.com/AndyG-0/conduit/releases) page,
generated from the merged PRs (see "Releasing" in `CONTRIBUTING.md`); this
file is no longer updated by the release script.

## [Unreleased]

- The self-hosted PWA's Docker image now runs as the unprivileged `node`
  user, pins its `node:22-alpine` base by digest, and has a `HEALTHCHECK`
  on the new `GET /api/health` endpoint. **Upgrading an existing install
  needs a one-time `chown` of the `conduit-data` volume**; see "Updating" in
  `DEPLOYMENT.md`.
- New optional `SESSION_COOKIE_NAME` server setting, for several Conduit
  servers on one hostname.
- A corrupt or unreadable data file is no longer replaced with defaults.
  `registry.json`/`preferences.json` (server and desktop app) are kept as
  `<name>.corrupt-<timestamp>` before starting from defaults; a corrupt
  `secrets.json` stops the server instead of resetting the passphrase (see
  "Recovering a corrupt data file" in `DEPLOYMENT.md`). All saves now write
  a temp file and rename it into place.
- `PUT /api/tiles/:id` with an unknown id now answers 404 like the other
  tile routes (it was 400), and every API error is a JSON `{ error }` body.

## [0.2.1] - 2026-10-10

- The self-hosted PWA's ESPN tile now also opens ESPN's watch page
  (`espn.com/watch/`) instead of the marketing home page, matching the
  desktop app. Existing installs still on the old default are migrated.

## [0.2.0] - 2026-10-09

- Windows support (WebView2). Each release now also ships an unsigned
  Windows `.msi` and NSIS `-setup.exe` alongside the macOS `.dmg`/`.app.zip`.
- Windows menubar (File/Edit/View/Window/Help), hidden while full screen.
- Ctrl-based shortcuts on Windows; return-to-grid is Ctrl+Shift+Backspace,
  because Windows reserves Ctrl+Shift+Escape for Task Manager. Help lists
  each platform's own shortcuts.
- Full-screen toggle button in Settings.
- Multi-arch (amd64/arm64) Docker images for the self-hosted PWA, published
  to `ghcr.io/andyg-0/conduit` on each tagged release.


- `docker-compose.yml` now pulls the published server image by default
  (`docker compose up -d --build` still builds from source). Caddy's
  host-published ports are configurable via `HTTP_PORT`/`HTTPS_PORT` env
  vars (see `.env.example`), defaulting to 80/443 as before.

- The ESPN tile opens ESPN's watch page (`espn.com/watch/`). Existing
  installs still on the old default are migrated.
- View > Home and the back-to-grid shortcut also close Settings and Help.
- Settings keeps its header and Back button pinned while scrolling, and
  keeps its scroll position after saving.


- ESPN playback on Windows (Chrome UA and Client Hints for ESPN, whose
  player fails under Edge's PlayReady path).
- Prime Video playback on Windows (`chrome.webview` hidden from pages).
- Tile favicons for sites whose base URL is a client-side route (e.g.
  Jellyfin), and SPA servers answering an unknown icon path with HTML.
- A tall grid is no longer cut off at the top in short windows.
- Scripts that Conduit injects into tile pages can reach the app again.
  Tauri rejects commands from remote pages that no capability allows, so
  the screensaver never saw activity inside a tile, and finished sign-in
  popups didn't close. Those pages are now granted exactly those two
  commands and nothing else.


- Debug logging to a temp file is compiled out of release builds.

## [0.1.1] - 2026-09-27

- MacOS release
- Initial commit: macOS single-tile prototype, scope decided to Windows/macOS
