import { expect, test, type Page } from "@playwright/test";
import {
  DEMO_PASSPHRASE,
  RUN_PREFIX,
  createTile,
  listTiles,
  openSignedIn,
  removeE2eTiles,
  tileButton,
  type Tile,
} from "./helpers";

// Smoke tests for a demo preview. They run after every deploy on data that
// persists, so they only rely on what the seed guarantees (the demo
// passphrase; the Settings/Help tiles that are always there), make their own
// uniquely named tiles, and put back any setting they change.

function baseURL(): string {
  return test.info().project.use.baseURL!;
}

test.beforeAll(async () => {
  await removeE2eTiles(baseURL());
});

test.afterAll(async () => {
  await removeE2eTiles(baseURL());
});

async function gridOrder(page: Page): Promise<string[]> {
  return page
    .locator("#grid .tile")
    .evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.tileId!));
}

test("sign-in rejects a wrong passphrase and accepts the demo one", async ({
  page,
}) => {
  await page.goto("/");
  const input = page.locator("#auth .auth-input");
  await expect(input).toBeVisible();
  await expect(page.locator("#auth .auth-copy")).toHaveText(
    "Enter the passphrase to continue.",
  );

  await input.fill("not the passphrase");
  await page.locator("#auth .auth-submit").click();
  await expect(page.locator("#auth .auth-error")).toBeVisible();
  await expect(page.locator("#grid")).toBeHidden();

  await input.fill(DEMO_PASSPHRASE);
  await page.locator("#auth .auth-submit").click();
  await expect(page.locator("#auth")).toBeHidden();
  await expect(page.locator("#grid")).toBeVisible();
  await expect(tileButton(page, "__settings__")).toBeVisible();
});

test("a tile added in Settings shows up on the grid", async ({ page }) => {
  const name = `${RUN_PREFIX} added`;
  await openSignedIn(page);

  await tileButton(page, "__settings__").click();
  const settings = page.locator("#settings");
  await expect(settings).toBeVisible();
  await settings.locator('#tile-form input[name="name"]').fill(name);
  await settings
    .locator('#tile-form input[name="base_url"]')
    .fill("http://e2e.demo.invalid/");
  await settings.locator('#tile-form button[type="submit"]').click();
  await expect(
    settings.locator(".settings-row-name", { hasText: name }),
  ).toBeVisible();

  await settings.locator("#settings-close").click();
  await expect(
    page.locator("#grid .tile .tile-name", { hasText: name }),
  ).toBeVisible();
  const tile = (await listTiles(page.request)).find((t) => t.name === name);
  expect(tile).toBeDefined();
  await expect(tileButton(page, tile!.id)).toBeVisible();
});

test("tiles reorder with E, an arrow key and Escape, and the order persists", async ({
  page,
}) => {
  await openSignedIn(page);
  const created: Tile[] = [];
  for (const suffix of ["one", "two", "three"]) {
    created.push(await createTile(page.request, `${RUN_PREFIX} ${suffix}`));
  }
  await page.reload();
  await expect(tileButton(page, created[2].id)).toBeVisible();

  // Three tiles in a row in the grid: at most one row break falls between
  // them, so one of the two neighbouring pairs is on the same row.
  const tops = await Promise.all(
    created.map(async (t) => (await tileButton(page, t.id).boundingBox())!.y),
  );
  const [first, second] =
    Math.abs(tops[0] - tops[1]) < 2
      ? [created[0], created[1]]
      : [created[1], created[2]];

  await tileButton(page, first.id).focus();
  await page.keyboard.press("e");
  await expect(page.locator("#grid")).toHaveClass(/is-editing/);
  await page.keyboard.press("ArrowRight");
  let order = await gridOrder(page);
  expect(order.indexOf(second.id)).toBeLessThan(order.indexOf(first.id));

  const saved = page.waitForResponse((r) =>
    r.url().endsWith("/api/tiles/reorder"),
  );
  await page.keyboard.press("Escape");
  expect((await saved).status()).toBe(204);
  await expect(page.locator("#grid")).not.toHaveClass(/is-editing/);

  await page.reload();
  await expect(tileButton(page, first.id)).toBeVisible();
  order = await gridOrder(page);
  expect(order.indexOf(second.id)).toBeLessThan(order.indexOf(first.id));
  const ids = (await listTiles(page.request)).map((t) => t.id);
  expect(ids.indexOf(second.id)).toBeLessThan(ids.indexOf(first.id));
});

test("a tile removed from the grid stays removed", async ({ page }) => {
  await openSignedIn(page);
  const tile = await createTile(page.request, `${RUN_PREFIX} to remove`);
  await page.reload();
  const button = tileButton(page, tile.id);
  await expect(button).toBeVisible();

  await button.focus();
  await page.keyboard.press("e");
  await page.keyboard.press("Delete");
  await expect(button.locator(".tile-delete-confirm")).toHaveClass(
    /is-confirming/,
  );
  const removed = page.waitForResponse(
    (r) =>
      r.url().endsWith(`/api/tiles/${tile.id}`) &&
      r.request().method() === "DELETE",
  );
  await page.keyboard.press("Enter");
  expect((await removed).status()).toBe(204);
  await expect(button).toHaveCount(0);

  const saved = page.waitForResponse((r) =>
    r.url().endsWith("/api/tiles/reorder"),
  );
  await page.keyboard.press("Escape");
  expect((await saved).status()).toBe(204);

  await page.reload();
  await expect(tileButton(page, "__settings__")).toBeVisible();
  await expect(button).toHaveCount(0);
  const ids = (await listTiles(page.request)).map((t) => t.id);
  expect(ids).not.toContain(tile.id);
});

test("a settings change persists after a reload", async ({ page }) => {
  await openSignedIn(page);
  const prefs = await page.request.get("/api/preferences");
  const original = ((await prefs.json()) as { theme: string }).theme;
  const next = original === "dark" ? "light" : "dark";

  try {
    await tileButton(page, "__settings__").click();
    const select = page.locator("#settings #theme-select");
    await expect(select).toHaveValue(original);
    const saved = page.waitForResponse(
      (r) => r.url().endsWith("/api/preferences/theme") && r.ok(),
    );
    await select.selectOption(next);
    await saved;

    await page.reload();
    await expect(page.locator("#grid")).toBeVisible();
    await tileButton(page, "__settings__").click();
    await expect(page.locator("#settings #theme-select")).toHaveValue(next);
  } finally {
    await page.request.put("/api/preferences/theme", {
      data: { theme: original },
    });
  }
});

test("the PWA service worker and its register script are served", async ({
  page,
}) => {
  // The preview is plain http at an IP:port, so the browser won't register
  // the worker here; check the files the page needs exist instead. The
  // server falls back to index.html for unknown paths, so a missing file
  // shows up as HTML, not a 404.
  await page.goto("/");
  const src = await page
    .locator('script[src$="registerSW.js"]')
    .getAttribute("src");
  expect(src).not.toBeNull();

  const register = await page.request.get(src!);
  expect(register.ok()).toBe(true);
  expect(register.headers()["content-type"]).toContain("javascript");
  expect(await register.text()).toContain("serviceWorker.register");

  const worker = await page.request.get("/sw.js");
  expect(worker.ok()).toBe(true);
  expect(worker.headers()["content-type"]).toContain("javascript");
  expect(await worker.text()).toContain("precacheAndRoute");
});

test("arrow keys move focus between grid tiles", async ({ page }) => {
  await openSignedIn(page);
  const firstTile = page.locator("#grid .tile").first();
  await expect(firstTile).toBeFocused();
  const firstId = await firstTile.getAttribute("data-tile-id");

  const focusedId = () =>
    page.evaluate(() =>
      document.activeElement?.classList.contains("tile")
        ? (document.activeElement as HTMLElement).dataset.tileId
        : null,
    );

  await page.keyboard.press("ArrowRight");
  await expect.poll(focusedId).not.toBe(firstId);
  expect(await focusedId()).not.toBeNull();

  await page.keyboard.press("ArrowLeft");
  await expect.poll(focusedId).toBe(firstId);
});
