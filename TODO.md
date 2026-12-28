# TODO

Chronological build order for what's still open — items are dropped from
this doc once shipped, not left here marked "done." See
[`ARCHITECTURE.md`](ARCHITECTURE.md) for the stack decision and the
Raspberry Pi / general-Linux spike results, and [`README.md`](README.md)
for the current shipped feature set. Items 1, 2, 4, 6, 7, 7a, 9, 12, and 14 from
earlier passes have shipped or closed and are gone from here for that
reason — their content lives in those two docs and in git history, not
duplicated here.

**Scope is Windows and macOS only** — Linux and Pi are dropped, not
deferred (see `ARCHITECTURE.md`). Both platforms build, run, and
ship from the same release workflow. What's open now: finishing Windows
DRM verification (item 8), real-hardware checks for remote/controller
input (items 3/5), Windows autostart/kiosk checks (item 10), and making the
update mechanism real (item 11).

## 3. Remote control support

Wire up remote input (exact remote/protocol TBD based on what's actually
available to test against) to grid navigation and the back-to-menu
shortcut. Still blocked on hardware to test against.

## 5. Controller support — best-effort, untested on hardware

D-pad/left-stick navigation (`src/gamepad.ts`) reuses the same
nearest-neighbor spatial-navigation logic (`findNextFocusTarget`) that
drives keyboard navigation. No physical game controller was available in
the dev environment to test the actual `Gamepad` API wiring against; the
shared nearest-neighbor logic has unit coverage, but the input plumbing
itself needs a real-hardware check before relying on it.

## 8. Windows verification

Repeat the macOS DRM check (see `ARCHITECTURE.md`'s stack decision)
against WebView2. Partially checked: WebView2 exposes both Widevine and
PlayReady (hardware PlayReady SL3000 is not available), and Netflix plays.
ESPN needed a Chrome UA and Client Hints override (`CHROME_USER_AGENT_DOMAINS` in
`src-tauri/src/webview/compat.rs`) because its Disney player routes the Edge
brand to PlayReady and then fails with Error Code 28, even in real Edge.
Still unchecked: the other seeded services.

## 10. Windows autostart / kiosk integration

`tauri-plugin-autostart` is wired in on both platforms, and the Settings
toggle is the same (a registry Run entry on Windows). Still to check on
real hardware: a fresh Windows login actually launches Conduit, and
whether a kiosk-style setup (e.g. Assigned Access, or launching straight
to fullscreen) is worth supporting.

## 11. Update mechanism — not built

There is no auto-update. Users install new versions by hand from the
GitHub Releases page. An earlier placeholder `tauri-plugin-updater` setup
(registered, but with `REPLACE_ME` endpoint/pubkey and nothing calling it)
was removed. `src/tauri-config.test.ts` now fails if a `REPLACE_ME` ends up
in `tauri.conf.json` again.

**Steps to add it:**
1. `pnpm tauri signer generate` to create a real keypair.
2. Add `tauri-plugin-updater` to `src-tauri/Cargo.toml`, register it in
   `src-tauri/src/lib.rs`, and add `plugins.updater` to `tauri.conf.json`
   with the real public key and an `endpoints` entry pointing at
   `https://github.com/AndyG-0/conduit/releases/latest/download/latest.json`.
3. Store the private key and its password as GitHub Actions secrets
   (`TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`).
4. Set `bundle.createUpdaterArtifacts: true` and pass the secrets as env vars
   in `promote.yml`'s build steps so `latest.json` and the `.sig` files are
   uploaded with each release.
5. Add a capability entry (`updater:default`) and a "check for updates"
   control in the UI.

## 13. Testing — macOS E2E not currently feasible

Rust and frontend unit tests are in place and run in CI
(`.github/workflows/ci.yml`) — see `CONTRIBUTING.md`. Automated end-to-end
testing (app launches, grid renders, a tile opens its webview) isn't
feasible on macOS today: Tauri's WebDriver harness (`tauri-driver`) only
supports WebView2 (Windows) and WebKitGTK (Linux) — there's no WKWebView
backend. Manual verification (`scripts/dev.sh`) is the fallback until that
changes or an alternative (e.g. driving the app via Accessibility APIs)
gets evaluated. Windows E2E via `tauri-driver` (which does support
WebView2) is feasible now and worth evaluating next.

## 14. First release not yet cut

Cutting the actual first tagged release is still a deliberate manual step
for whenever the maintainer decides it's ready — see `CONTRIBUTING.md` for
the exact steps (the Promote workflow, `scripts/release.sh`).

## PWA (browser + self-hosted backend)

A second, coexisting surface (`server/`, `web/`, `shared/`) alongside the
native app — see `ARCHITECTURE.md`'s client-server/PWA alternative writeup
for the design rationale and [`DEPLOYMENT.md`](DEPLOYMENT.md) for how to run
it. Kept separate from the numbered list above since it's an independent
build track with its own open items. Workspace scaffolding, the Express
backend (registry/auth/tiles/preferences/favicon-proxy with SSRF guarding),
the frontend rewrite, and the Docker/Caddy deployment are done and verified
(`pnpm -r test` passes across `shared`/`web`/`server`; the Docker image and
compose stack have been built and run end-to-end).

### 15. Screensaver parity — optional, deferred

TMDB/Jellyfin hero-banner parity is done: `server/src/lib/tmdb.ts` and
`server/src/lib/jellyfin-banner.ts` back real implementations of
`GET /api/proxy/trending` and `GET /api/proxy/jellyfin/:tileId`, and
`web/src/trending.ts` / `web/src/jellyfin.ts` port the native app's
`trending.ts`/`jellyfin.ts` to consume them — the hero banner shows real
trending artwork/titles and Jellyfin "recently added" art in the PWA exactly
as it does natively.

`screensaver.ts` (the Apple Aerial video screensaver) is still not ported —
it depends on native-only concepts (fullscreen state, gamepad polling, a
separate native tile webview's activity-relay events) that don't have a PWA
equivalent yet. Out of scope for this work; pick up separately if wanted.

### 16. Real-device verification — not yet done

Everything below needs an actual browser/mobile device on a LAN, which isn't
available in a dev sandbox:
- Caddy's internal-CA cert trust flow and PWA install ("Add to Home Screen")
  on a second LAN device.
- Tile launch → same-tab navigation → browser Back returns to a working
  grid, against at least two real streaming sites (SPA history depth varies
  per site).
- Fullscreen survives a Back-navigation round trip.
- Favicon proxy actually renders in a browser's Network tab (only
  curl/server-side-tested so far).
- A custom tile added through Settings persists across a real container
  restart (persistence logic is unit-tested; an actual restart wasn't).
