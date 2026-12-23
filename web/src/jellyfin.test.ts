import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppTileView, TrendingBanner } from "@conduit/shared";
import { proxyApi } from "./api-client";
import { refreshAllJellyfinBanners, refreshJellyfinBanner } from "./jellyfin";
import { setBannerFor } from "./trending";

vi.mock("./api-client", () => ({ proxyApi: { jellyfinBanner: vi.fn() } }));
vi.mock("./trending", () => ({ setBannerFor: vi.fn() }));

const jellyfinBanner = vi.mocked(proxyApi.jellyfinBanner);

const tile = (id: string, jellyfin_api_key_set: boolean): AppTileView => ({
  id,
  name: `Jellyfin ${id}`,
  base_url: `http://jellyfin-${id}.local`,
  icon_slug: null,
  jellyfin_api_key_set,
});
const banner: TrendingBanner = {
  titles: ["Recently Added"],
  backdrop_url: "/api/proxy/jellyfin-image/x",
};

afterEach(() => {
  vi.clearAllMocks();
});

describe("refreshJellyfinBanner", () => {
  it("skips tiles without a Jellyfin key", async () => {
    const onUpdate = vi.fn();

    await refreshJellyfinBanner(tile("a", false), onUpdate);

    expect(jellyfinBanner).not.toHaveBeenCalled();
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it("stores the banner in the shared cache and calls onUpdate", async () => {
    jellyfinBanner.mockResolvedValue(banner);
    const onUpdate = vi.fn();

    await refreshJellyfinBanner(tile("a", true), onUpdate);

    expect(jellyfinBanner).toHaveBeenCalledWith("a");
    expect(setBannerFor).toHaveBeenCalledWith("a", banner);
    expect(onUpdate).toHaveBeenCalledTimes(1);
  });

  it("is silent when the server has no banner", async () => {
    jellyfinBanner.mockResolvedValue(null);
    const onUpdate = vi.fn();

    await refreshJellyfinBanner(tile("a", true), onUpdate);

    expect(setBannerFor).not.toHaveBeenCalled();
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it("is silent when the request fails", async () => {
    jellyfinBanner.mockRejectedValue(new Error("unreachable"));
    const onUpdate = vi.fn();

    await expect(
      refreshJellyfinBanner(tile("a", true), onUpdate),
    ).resolves.toBeUndefined();
    expect(setBannerFor).not.toHaveBeenCalled();
    expect(onUpdate).not.toHaveBeenCalled();
  });
});

describe("refreshAllJellyfinBanners", () => {
  it("fetches once per tile that has a key", async () => {
    jellyfinBanner.mockResolvedValue(banner);
    const onUpdate = vi.fn();

    await refreshAllJellyfinBanners(
      [tile("a", true), tile("b", false), tile("c", true)],
      onUpdate,
    );

    expect(jellyfinBanner.mock.calls).toEqual([["a"], ["c"]]);
    expect(onUpdate).toHaveBeenCalledTimes(2);
  });

  it("one failing server doesn't stop the others", async () => {
    jellyfinBanner.mockImplementation((id) =>
      id === "a" ? Promise.reject(new Error("down")) : Promise.resolve(banner),
    );

    await refreshAllJellyfinBanners(
      [tile("a", true), tile("b", true)],
      () => {},
    );

    expect(setBannerFor).toHaveBeenCalledTimes(1);
    expect(setBannerFor).toHaveBeenCalledWith("b", banner);
  });
});
