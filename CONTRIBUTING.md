# Contributing

## Setup

- [pnpm](https://pnpm.io)
- A stable Rust toolchain (`rustup default stable`)
- Tauri's [platform prerequisites](https://v2.tauri.app/start/prerequisites/)
  for the OS you're building on (see "Windows" below)

```sh
pnpm install
pnpm dev:app
```

`pnpm dev:app` runs `scripts/dev.sh`, which wraps `pnpm tauri dev` and tees
its output to `conduit-dev.log` (gitignored) so it can be tailed from
another terminal.

### macOS: avoiding repeated Keychain prompts

`scripts/dev.sh` ad-hoc signs local builds to skip a login-keychain
password prompt during signing. The trade-off: an ad-hoc signature is a
hash of the binary, so it's a new identity every rebuild, and macOS
re-prompts "Conduit wants to use your confidential information" for the
TMDB/Jellyfin keys stored in Keychain (`src-tauri/src/secrets.rs`) on every
build too — "Always Allow" never sticks.

Fix, one-time: create a local self-signed code-signing certificate —
Keychain Access → **Certificate Assistant → Create a Certificate**, set
Identity Type to "Self Signed Root" and Certificate Type to "Code
Signing" — then export its name as `APPLE_SIGNING_IDENTITY` in your shell
profile (`~/.zshrc`, `~/.bashrc`, etc.):

```sh
export APPLE_SIGNING_IDENTITY="Conduit Dev"
```

`scripts/dev.sh` picks up that override automatically. Signing with the
same certificate every build keeps the app's identity stable across
rebuilds, so Keychain remembers "Always Allow" instead of re-prompting.

### Windows

- Visual Studio 2022 Build Tools with the **Desktop development with C++**
  workload (MSVC + a Windows SDK), and the `stable-x86_64-pc-windows-msvc`
  Rust toolchain.
- The WebView2 runtime ships with Windows 10/11, so there's nothing extra
  to install for it.
- Clone to a Windows path (e.g. `C:\dev\conduit`), not a WSL path — cargo
  and `cmd.exe` both misbehave on `\\wsl.localhost\...` UNC paths. From
  WSL, the same checkout is reachable at `/mnt/c/dev/conduit`.
- `pnpm dev:app` needs `bash` on `PATH` (Git for Windows provides it);
  `pnpm tauri dev` works directly otherwise.

## Before opening a PR

Run the full check suite locally — this is exactly what CI
(`.github/workflows/ci.yml`) runs, since `ci.yml` itself just calls this
script:

```sh
./scripts/ci.sh                # add --with-install to also run `pnpm install`
```

The native end-to-end smoke tests in [`e2e-native/`](e2e-native/README.md)
drive the built app with WebdriverIO on macOS and Windows; CI runs them
(`.github/workflows/e2e-native.yml`) on PRs touching the app. To run them
locally:

```sh
pnpm -C e2e-native build:app   # debug build with the test-only `e2e` feature
pnpm -C e2e-native e2e
```

They can't press the OS-global back-to-grid shortcut, play anything in a
real streaming service or check gamepad input, so for changes there still do
a manual pass with `pnpm dev:app`: Enter launches a tile, the back-to-grid
shortcut works from inside a launched tile, Cmd+Enter toggles fullscreen. On
Windows, use Ctrl in place of Cmd, and Ctrl+Shift+Backspace for
back-to-grid.

## Preview copies

The self-hosted PWA (`server/` serving `web/`) has a preview contract in
`.preview/` for claude-queue, which starts each PR branch as a throwaway
review copy on the homelab server:

- `preview.toml` says what to start, which port to publish, the health
  check (`GET /api/health`), the seed and the e2e suite.
- `compose.yaml` builds the same `Dockerfile` as `docker-compose.yml`,
  without Caddy, published ports or host paths. Keep the two in step when
  the server's env vars or health check change.
- The seed (`server/src/preview/seed.ts`, demo profile only) sets the demo
  passphrase `conduit-demo` and adds two made-up tiles on `.invalid` hosts.
  It goes through the running server's API and does nothing once a
  passphrase exists.
- `e2e/` is a Playwright smoke suite (sign-in, add/reorder/remove a tile,
  settings persist, keyboard grid navigation). It runs after every deploy
  on data that persists, so tests create their own `[e2e] …` tiles, clean
  them up, and never count tiles. `@playwright/test` and the image tag in
  `e2e/Dockerfile` are pinned to the same version.

To run the suite against a local server: `pnpm -C web build && pnpm -C
server build`; in `server/`, start `DATA_DIR=/tmp/conduit-e2e node
dist/index.js` and, once it's up, run `PREVIEW_PROFILE=demo node
dist/preview/seed.js`; then in `.preview/e2e`: `npm install && npx
playwright install chromium && BASE_URL=http://localhost:8080 npx playwright
test`.

## Code conventions

- Rust: standard `rustfmt` formatting, `clippy`-clean with `-D warnings`.
- TypeScript: no frontend framework — the grid and settings view are plain
  DOM manipulation. Keep new UI consistent with that rather than
  introducing a framework for a single feature.
- Pure logic that can be unit tested without the DOM or a running Tauri app
  (e.g. `src/spatial-nav.ts`, domain-confinement checks in
  `src-tauri/src/webview/policy.rs`) should be — see the existing tests for the
  pattern.
- Adding a new seeded streaming service: add it to `default_seed()` in
  `src-tauri/src/app_config.rs`, and if you have a legitimately-licensed
  brand mark for it, add the SVG to `src/assets/logos/`, wire it into
  `src/icons.ts`, and record its source/license in
  [`NOTICE.md`](NOTICE.md). Don't add a logo you can't attribute — the
  monogram fallback exists for exactly this case.

## Releasing

Releases move through three channels, each a git tag:

- **edge**: every push to `main`. `.github/workflows/edge.yml` runs the
  frontend checks and unit tests, pushes the PWA server image as
  `ghcr.io/andyg-0/conduit:edge` and `:sha-<12 hex of the commit>`
  (`linux/amd64`), then moves the `edge` tag to the commit.
- **test**: Actions > Promote > Run workflow with `channel: test` (or
  `gh workflow run promote.yml -f channel=test`). Makes a `vX.Y.Z-rc.N`
  GitHub pre-release of the commit tagged `edge`.
- **stable**: the same with `channel: stable`. Makes the `vX.Y.Z` release
  of the commit tagged `test`.

Promotion (`.github/workflows/promote.yml`, running `scripts/release.sh`)
never rebuilds the image: it retags edge's `:sha-` image `:<channel>` and
`:vX.Y.Z` (or `:vX.Y.Z-rc.N`, the same name as the git tag; stable also
`:latest`). It does build the macOS and Windows
installers from the promoted commit, stamped with the release's version
(`pnpm tauri build --config`), and attaches them to the release. The version
files (`package.json`, `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`)
are no longer bumped.

The version comes from the labels of the PRs merged since the last
`vX.Y.Z`: `breaking` is a major bump, `feature` or `enhancement` a minor
bump, anything else a patch; the workflow's `version` input overrides it.
The same labels sort the generated release notes (`.github/release.yml`),
so label every PR. `scripts/release.sh <test|stable> --dry-run` shows what
a promotion would do, using your own `gh` login.

## Scope

Windows and macOS only — Linux and Raspberry Pi were evaluated and dropped
(see [`ARCHITECTURE.md`](ARCHITECTURE.md)). [`TODO.md`](TODO.md) is the
source of truth for what's built, what's deferred, and why.
