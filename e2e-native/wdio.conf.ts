import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { TauriCapabilities } from "@wdio/tauri-service";

const here = dirname(fileURLToPath(import.meta.url));

// Built by `pnpm build:app` (a debug build with the test-only `e2e` cargo
// feature); see README.md.
const application = resolve(
  here,
  "../src-tauri/target/debug",
  process.platform === "win32" ? "conduit.exe" : "conduit",
);

// The app keeps its tiles, settings and tile sessions here instead of the
// real config/data dirs (see src-tauri/src/paths.rs), so it starts with the
// default tiles and never touches a real install's. `pnpm e2e` (run.mjs)
// passes one dir to both of its runs and removes it afterwards, which is what
// lets the restart spec see what the first one saved; an ad-hoc `wdio run`
// gets a fresh one in the OS temp dir. This file is loaded by the launcher
// and again by each worker, so the dir travels through the environment.
if (!process.env.CONDUIT_E2E_DIR) {
  process.env.CONDUIT_E2E_DIR = mkdtempSync(join(tmpdir(), "conduit-e2e-"));
}
const e2eDir = process.env.CONDUIT_E2E_DIR!;

const conduit: TauriCapabilities = {
  browserName: "tauri",
  "tauri:options": { application },
};

export const config: WebdriverIO.Config = {
  runner: "local",
  // `pnpm e2e` runs these one per `wdio run` (see run.mjs): the service
  // launches the app once per run, so specs in one run share one launch.
  specs: ["./test/1-launcher.e2e.ts"],
  maxInstances: 1,
  capabilities: [conduit],
  services: [
    [
      "@wdio/tauri-service",
      {
        // The default `embedded` provider: the WebDriver server built into
        // the app, the only free option that also works on macOS.
        env: { CONDUIT_E2E_DIR: e2eDir },
        captureBackendLogs: true,
        captureFrontendLogs: true,
      },
    ],
  ],
  logLevel: "warn",
  waitforTimeout: 10_000,
  connectionRetryTimeout: 90_000,
  connectionRetryCount: 2,
  framework: "mocha",
  reporters: ["spec"],
  mochaOpts: {
    ui: "bdd",
    timeout: 60_000,
  },
};
