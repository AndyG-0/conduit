import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Preferences, TrendingBanner } from "@conduit/shared";
import type * as ApiClient from "./api-client";
import type * as Trending from "./trending";

// trending.ts keeps its catalog at module scope, so each test gets a fresh
// copy via resetModules + dynamic import (with the API mocked fresh too).
let api: typeof ApiClient;
let trending: typeof Trending;
const getPrefs = () => vi.mocked(api.preferencesApi.get);
const getTrending = () => vi.mocked(api.proxyApi.trending);

const prefs = (tmdb_api_key_set: boolean): Preferences => ({
  screensaver_enabled: true,
  theme: "system",
  tmdb_api_key_set,
});
const banner = (title: string): TrendingBanner => ({
  titles: [title],
  backdrop_url: `https://image.example/${title}.jpg`,
});

beforeEach(async () => {
  vi.resetModules();
  vi.doMock("./api-client", () => ({
    preferencesApi: { get: vi.fn() },
    proxyApi: { trending: vi.fn() },
  }));
  api = await import("./api-client");
  trending = await import("./trending");
});

afterEach(() => {
  vi.doUnmock("./api-client");
});

describe("trendingFor / setBannerFor", () => {
  it("returns null for a tile with no banner", () => {
    expect(trending.trendingFor("unknown")).toBeNull();
  });

  it("returns a banner stored with setBannerFor", () => {
    trending.setBannerFor("t1", banner("A"));
    expect(trending.trendingFor("t1")).toEqual(banner("A"));
  });
});

describe("fallbackGradient", () => {
  it("is a stable per-name gradient onto the page background", () => {
    const g = trending.fallbackGradient("Netflix");
    expect(g).toMatch(/^linear-gradient\(135deg, .+, var\(--bg-page\)\)$/);
    expect(trending.fallbackGradient("Netflix")).toBe(g);
  });
});

describe("refreshTrendingCatalog", () => {
  it("does nothing without a TMDB key", async () => {
    getPrefs().mockResolvedValue(prefs(false));
    const onUpdate = vi.fn();

    await trending.refreshTrendingCatalog(onUpdate);

    expect(getTrending()).not.toHaveBeenCalled();
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it("is silent when the preferences request fails", async () => {
    getPrefs().mockRejectedValue(new Error("offline"));
    const onUpdate = vi.fn();

    await expect(
      trending.refreshTrendingCatalog(onUpdate),
    ).resolves.toBeUndefined();
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it("is silent when the trending request fails or is empty", async () => {
    getPrefs().mockResolvedValue(prefs(true));
    const onUpdate = vi.fn();

    getTrending().mockRejectedValueOnce(new Error("502"));
    await trending.refreshTrendingCatalog(onUpdate);
    getTrending().mockResolvedValueOnce({});
    await trending.refreshTrendingCatalog(onUpdate);

    expect(onUpdate).not.toHaveBeenCalled();
  });

  it("stores fetched banners and calls onUpdate", async () => {
    getPrefs().mockResolvedValue(prefs(true));
    getTrending().mockResolvedValue({ netflix: banner("Show") });
    const onUpdate = vi.fn();

    await trending.refreshTrendingCatalog(onUpdate);

    expect(trending.trendingFor("netflix")).toEqual(banner("Show"));
    expect(onUpdate).toHaveBeenCalledTimes(1);
  });

  it("merges with banners already set (e.g. by Jellyfin) instead of replacing them", async () => {
    trending.setBannerFor("jelly", banner("Movie"));
    getPrefs().mockResolvedValue(prefs(true));
    getTrending().mockResolvedValue({ netflix: banner("Show") });

    await trending.refreshTrendingCatalog(() => {});

    expect(trending.trendingFor("jelly")).toEqual(banner("Movie"));
    expect(trending.trendingFor("netflix")).toEqual(banner("Show"));
  });
});
