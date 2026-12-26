import { pathToFileURL } from "node:url";
import type { AppTileInput } from "@conduit/shared";
import { PORT } from "../config.js";

/**
 * Seed for a claude-queue preview copy (`.preview/preview.toml` `seed`): sets
 * the demo passphrase and adds a couple of made-up tiles next to the default
 * streaming lineup, so a reviewer lands on a working grid instead of the
 * first-run setup screen.
 *
 * It goes through the running server's own HTTP API rather than writing
 * `secrets.json`/`registry.json`: the server holds both in memory and would
 * overwrite a file edited behind its back on its next save.
 *
 * Demo profile only. Runs once per fresh data volume: once a passphrase
 * exists it changes nothing, so what a reviewer did in the app survives a
 * re-run.
 */

/** Fake credential for demo previews only (shown on the PR). */
export const DEMO_PASSPHRASE = "conduit-demo";

/** `.invalid` hosts never resolve, so these tiles can't reach anything real
 * (no favicon fetch, no Jellyfin call: no API key is set). */
export const DEMO_TILES: AppTileInput[] = [
  {
    name: "Jellyfin (demo)",
    base_url: "http://jellyfin.demo.invalid/",
    icon_slug: null,
  },
  {
    name: "Home Photos (demo)",
    base_url: "http://photos.demo.invalid/",
    icon_slug: null,
  },
];

export type SeedResult = "seeded" | "already-seeded";

async function expectOk(res: Response, what: string): Promise<void> {
  if (!res.ok) {
    throw new Error(`${what} failed: HTTP ${res.status} ${await res.text()}`);
  }
}

export async function seedDemo(
  baseUrl: string,
  profile: string | undefined,
): Promise<SeedResult> {
  if (profile !== "demo") {
    throw new Error(
      `refusing to seed: PREVIEW_PROFILE is ${JSON.stringify(profile ?? "")}, expected "demo"`,
    );
  }

  const statusRes = await fetch(`${baseUrl}/api/auth/status`);
  await expectOk(statusRes, "GET /api/auth/status");
  const status = (await statusRes.json()) as { needsSetup: boolean };
  if (!status.needsSetup) return "already-seeded";

  const setupRes = await fetch(`${baseUrl}/api/auth/setup`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase: DEMO_PASSPHRASE }),
  });
  await expectOk(setupRes, "POST /api/auth/setup");
  // Only the `name=value` part goes back; the attributes are for browsers.
  const cookie = (setupRes.headers.get("set-cookie") ?? "").split(";")[0];

  for (const tile of DEMO_TILES) {
    const res = await fetch(`${baseUrl}/api/tiles`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify(tile),
    });
    await expectOk(res, `POST /api/tiles (${tile.name})`);
  }
  return "seeded";
}

// `node dist/preview/seed.js` inside the server container.
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  seedDemo(`http://127.0.0.1:${PORT}`, process.env.PREVIEW_PROFILE).then(
    (result) => {
      console.log(`preview seed: ${result}`);
    },
    (err: unknown) => {
      console.error(`preview seed: ${String(err)}`);
      process.exitCode = 1;
    },
  );
}
