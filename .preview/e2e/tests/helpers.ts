import {
  expect,
  request as playwrightRequest,
  type APIRequestContext,
  type Page,
} from "@playwright/test";

/** Set by the preview seed (server/src/preview/seed.ts `DEMO_PASSPHRASE`). */
export const DEMO_PASSPHRASE = "conduit-demo";

/** Every tile these tests create starts with this marker, so cleanup can find
 * leftovers from any earlier run without touching a reviewer's tiles. */
const MARKER = "[e2e]";

/** Plus a per-run id, so a test only ever looks up tiles it made itself. */
export const RUN_PREFIX = `${MARKER} ${Date.now().toString(36)}${Math.random()
  .toString(36)
  .slice(2, 6)}`;

export interface Tile {
  id: string;
  name: string;
  base_url: string;
  icon_slug: string | null;
}

export async function login(api: APIRequestContext): Promise<void> {
  const res = await api.post("/api/auth/login", {
    data: { passphrase: DEMO_PASSPHRASE },
  });
  expect(res.status(), await res.text()).toBe(200);
}

/** Signs the page's browser context in through the API (the cookie is shared
 * with the page) and opens the grid. */
export async function openSignedIn(page: Page): Promise<void> {
  await login(page.request);
  await page.goto("/");
  await expect(page.locator("#grid")).toBeVisible();
  await expect(tileButton(page, "__settings__")).toBeVisible();
}

export async function listTiles(api: APIRequestContext): Promise<Tile[]> {
  const res = await api.get("/api/tiles");
  expect(res.status()).toBe(200);
  return (await res.json()) as Tile[];
}

export async function createTile(
  api: APIRequestContext,
  name: string,
): Promise<Tile> {
  const res = await api.post("/api/tiles", {
    data: { name, base_url: "http://e2e.demo.invalid/", icon_slug: null },
  });
  expect(res.status(), await res.text()).toBe(201);
  return (await res.json()) as Tile;
}

export function tileButton(page: Page, id: string) {
  return page.locator(`#grid .tile[data-tile-id="${id}"]`);
}

/** Removes the tiles this run (or an earlier, failed one) left behind. */
export async function removeE2eTiles(baseURL: string): Promise<void> {
  const api = await playwrightRequest.newContext({ baseURL });
  try {
    await login(api);
    for (const tile of await listTiles(api)) {
      if (tile.name.startsWith(`${MARKER} `)) {
        await api.delete(`/api/tiles/${tile.id}`);
      }
    }
  } finally {
    await api.dispose();
  }
}
