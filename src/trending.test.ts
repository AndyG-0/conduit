import { clearMocks } from "@tauri-apps/api/mocks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { callsTo, installBackend, tile } from "./test/harness";
import type { FakeBackend } from "./test/harness";

// Both modules cache banners at module scope for the whole session, so each
// test imports a fresh copy.
let trending: typeof import("./trending");
let jellyfin: typeof import("./jellyfin");

beforeEach(async () => {
  vi.resetModules();
  trending = await import("./trending");
  jellyfin = await import("./jellyfin");
});

afterEach(() => {
  clearMocks();
});

const NETFLIX = {
  titles: ["Show A", "Show B"],
  backdrop_url: "https://t/a.jpg",
};
const HULU = { titles: ["Show C"], backdrop_url: "https://t/c.jpg" };
const JELLY = { titles: ["Home Movie"], backdrop_url: "https://jf/1.jpg" };

const withKey = (overrides: Partial<FakeBackend> = {}) =>
  installBackend({
    preferences: {
      screensaver_enabled: true,
      theme: "dark",
      tmdb_api_key_set: true,
    },
    ...overrides,
  });

describe("refreshTrendingCatalog", () => {
  it("skips the fetch entirely without a TMDB key", async () => {
    installBackend({ trending: { netflix: NETFLIX } });
    const onUpdate = vi.fn();
    await trending.refreshTrendingCatalog(onUpdate);
    expect(callsTo("fetch_trending_catalog")).toHaveLength(0);
    expect(onUpdate).not.toHaveBeenCalled();
    expect(trending.trendingFor("netflix")).toBeNull();
  });

  it("caches each tile's banner and notifies once", async () => {
    withKey({ trending: { netflix: NETFLIX, hulu: HULU } });
    const onUpdate = vi.fn();
    await trending.refreshTrendingCatalog(onUpdate);
    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(trending.trendingFor("netflix")).toEqual(NETFLIX);
    expect(trending.trendingFor("hulu")).toEqual(HULU);
    expect(trending.trendingFor("espn")).toBeNull();
  });

  it("does nothing when the catalog comes back empty", async () => {
    withKey({ trending: {} });
    const onUpdate = vi.fn();
    await trending.refreshTrendingCatalog(onUpdate);
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it("is silent when get_preferences or the fetch rejects", async () => {
    const onUpdate = vi.fn();
    installBackend({ failures: { get_preferences: "boom" } });
    await expect(
      trending.refreshTrendingCatalog(onUpdate),
    ).resolves.toBeUndefined();
    withKey({ failures: { fetch_trending_catalog: "offline" } });
    await expect(
      trending.refreshTrendingCatalog(onUpdate),
    ).resolves.toBeUndefined();
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it("merges with banners another source already added", async () => {
    trending.setBannerFor("jelly", JELLY);
    withKey({ trending: { netflix: NETFLIX } });
    await trending.refreshTrendingCatalog(() => {});
    expect(trending.trendingFor("jelly")).toEqual(JELLY);
    expect(trending.trendingFor("netflix")).toEqual(NETFLIX);
  });
});

describe("fallbackGradient", () => {
  it("is stable per name and differs between names", () => {
    const a = trending.fallbackGradient("Alpha");
    expect(a).toBe(trending.fallbackGradient("Alpha"));
    expect(a).toMatch(/^linear-gradient\(135deg, .+, var\(--bg-page\)\)$/);
    expect(trending.fallbackGradient("Zulu")).not.toBe(a);
  });
});

describe("Jellyfin banners", () => {
  it("only fetches for tiles with a saved key, and folds results into the trending cache", async () => {
    const jf = tile("jelly", {
      name: "Jellyfin",
      base_url: "https://jf.example.com",
      jellyfin_api_key_set: true,
    });
    installBackend({ jellyfinBanners: { jelly: JELLY } });
    const onUpdate = vi.fn();
    await jellyfin.refreshAllJellyfinBanners([tile("alpha"), jf], onUpdate);

    expect(callsTo("fetch_jellyfin_banner")).toEqual([
      { tileId: "jelly", baseUrl: "https://jf.example.com" },
    ]);
    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(trending.trendingFor("jelly")).toEqual(JELLY);
  });

  it("is silent when the server is unreachable or has nothing", async () => {
    const jf = tile("jelly", { jellyfin_api_key_set: true });
    const onUpdate = vi.fn();
    installBackend({ failures: { fetch_jellyfin_banner: "ECONNREFUSED" } });
    await jellyfin.refreshJellyfinBanner(jf, onUpdate);
    installBackend({ jellyfinBanners: {} });
    await jellyfin.refreshJellyfinBanner(jf, onUpdate);
    expect(onUpdate).not.toHaveBeenCalled();
    expect(trending.trendingFor("jelly")).toBeNull();
  });
});
