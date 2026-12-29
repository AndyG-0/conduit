# CLAUDE.md

Conduit is a TV-style launcher for streaming services in two forms: a native
desktop app (Tauri 2, macOS and Windows) and a self-hosted PWA (Express server
serving a browser frontend, shipped as a Docker image). Read
[`ARCHITECTURE.md`](ARCHITECTURE.md) for the design, [`TODO.md`](TODO.md) for
status, [`CONTRIBUTING.md`](CONTRIBUTING.md) for setup and conventions, and
[`DEPLOYMENT.md`](DEPLOYMENT.md) for running the server.

## Commands

```sh
pnpm install --frozen-lockfile   # pnpm 12 workspace, Node 22
pnpm dev:app                     # desktop app (Tauri dev, logs to conduit-dev.log)
./scripts/dev-pwa.sh             # PWA server + web frontend
```

Checks (what CI and the queue runner run):

```sh
pnpm format:check && pnpm lint && pnpm typecheck && pnpm build && pnpm test
./scripts/ci.sh       # the above plus cargo fmt/clippy/check/test (ci.yml, macOS + Windows)
./scripts/ci-pwa.sh   # shared/server/web checks and builds (ci.yml `pwa` job)
pnpm -C web build     # the PWA build (vite-plugin-pwa); root `pnpm build` doesn't build web/
```

- `pnpm typecheck` and `pnpm test` run the root project, then every workspace
  (`pnpm -r --if-present`).
- Native e2e (WebdriverIO): `pnpm -C e2e-native build:app && pnpm -C e2e-native e2e`
  (`.github/workflows/e2e-native.yml`). Preview e2e (Playwright 1.63.0): `.preview/e2e/`.

## Layout

```
src-tauri/   Rust core: windows, app registry and preferences (json_store.rs),
             webviews and domain confinement (webview/policy.rs), secrets in
             the OS keychain (secrets.rs), shortcuts, autostart
src/         Desktop launcher UI: grid, settings, spatial nav, gamepad
shared/      @conduit/shared: types and DOM-free logic used by src/ and web/
server/      @conduit/server: Express 5 API, data files in DATA_DIR,
             TMDB/Jellyfin proxies (routes/, lib/, middleware/)
web/         @conduit/web: the PWA frontend served by server/
e2e-native/  WebdriverIO smoke tests of the built desktop app
.preview/    claude-queue preview contract (compose, seed, Playwright e2e)
scripts/     dev/CI wrappers and release.sh (promotion)
spikes/      throwaway feasibility code, not shipped (ignored by prettier)
```

## Conventions

- TypeScript: no frontend framework; UI is plain DOM. Prettier and ESLint
  (`eslint.config.js`) decide style; `*.md` files are not prettier-checked.
- Rust: rustfmt defaults (`rustfmt.toml` only sets the edition), clippy clean with `-D warnings`.
- Put DOM-free logic in `shared/src/` (or a pure module) so it can be unit
  tested; see `shared/src/spatial-nav.ts`.
- Server errors: throw `NotFoundError` / `ValidationError`
  (`server/src/lib/errors.ts`); `server/src/middleware/errors.ts` is the one
  place they become HTTP responses, always a JSON `{ error }` body.
- Data files are written via a temp file and rename; a corrupt file is kept
  as `<name>.corrupt-<timestamp>`, never silently overwritten.
- Tests sit next to the code (`*.test.ts`), server tests in `server/test/`,
  Rust tests in `#[cfg(test)]` modules. Vitest everywhere: root `src/` runs
  in jsdom with `src/test/harness.ts`, `web/` in jsdom (`web/vitest.config.ts`),
  `shared/` and `server/` in node.
- New seeded streaming service: `default_seed()` in
  `src-tauri/src/app_config.rs`; logos need an attributable license in
  `NOTICE.md`.

## Releasing

Every merge to `main` is the `edge` channel (`.github/workflows/edge.yml`).
The Promote workflow (`.github/workflows/promote.yml`, `scripts/release.sh`)
makes `test` and `stable` releases. Label PRs `breaking`, `feature`, `bug`,
`dependencies`, ...: the labels pick the version bump and the release-note
section (`.github/release.yml`). Details in `CONTRIBUTING.md`.

## Gotchas

- `src/test/harness.ts` boots `main.ts` once per test file; don't re-import
  `main.ts` in a file (old key listeners stay attached).
- Modules with module-level state (`shared/src/gamepad.ts`, `theme.ts`) need
  `vi.resetModules()` and a dynamic import per test.
- The server answers unknown paths with `index.html` (200), so a missing
  static file doesn't 404.
- New dependencies with install scripts must be listed under `allowBuilds`
  in `pnpm-workspace.yaml`, or pnpm install fails.
- Server settings are environment variables; `.env.example` lists them.
- The Dockerfile and workflows pin pnpm 12.6.0 and `node:22`; move them
  together.
