// Runs the native e2e suite as two separate `wdio run`s over one throwaway
// config/data dir. The service launches the app once per run (its embedded
// WebDriver lives inside the app) and quits it at the end, so the second run
// is a real restart of the app that the first one set up.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const wdio = join(here, "node_modules", "@wdio", "cli", "bin", "wdio.js");
const specs = ["./test/1-launcher.e2e.ts", "./test/2-restart.e2e.ts"];

const e2eDir = mkdtempSync(join(tmpdir(), "conduit-e2e-"));
let status = 0;
try {
  for (const spec of specs) {
    const run = spawnSync(
      process.execPath,
      [wdio, "run", "./wdio.conf.ts", "--spec", spec],
      {
        cwd: here,
        stdio: "inherit",
        env: { ...process.env, CONDUIT_E2E_DIR: e2eDir },
      },
    );
    status = run.status ?? 1;
    if (status !== 0) break;
  }
} finally {
  // On Windows, WebView2 helper processes can outlive the app for a moment
  // and keep files open; a leftover temp dir mustn't fail a passing run.
  try {
    rmSync(e2eDir, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 500,
    });
  } catch (error) {
    console.warn(`Couldn't remove ${e2eDir}: ${String(error)}`);
  }
}
process.exit(status);
