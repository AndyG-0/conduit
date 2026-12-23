import { emit } from "@tauri-apps/api/event";
import { clearMocks } from "@tauri-apps/api/mocks";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  $,
  backend,
  bootApp,
  flush,
  focusedTileId,
  tile,
} from "./test/harness";
import { keyboardShortcuts } from "./platform";

// Boots once and keeps the startup IPC mock (see `bootApp`), since the
// `listen` handlers for app events live in it.
beforeAll(async () => {
  await bootApp(
    {
      tiles: [
        tile("alpha"),
        tile("bravo"),
        tile("jelly", { name: "Jellyfin", jellyfin_api_key_set: true }),
      ],
      preferences: {
        screensaver_enabled: false,
        theme: "light",
        tmdb_api_key_set: true,
      },
      trending: {
        alpha: {
          titles: ["Show A", "Show B"],
          backdrop_url: "https://img.example.com/a.jpg",
        },
      },
      jellyfinBanners: {
        jelly: {
          titles: ["Home Movie"],
          backdrop_url: "https://jf.example.com/1.jpg",
        },
      },
    },
    { keepMocks: true },
  );
});

afterAll(() => {
  clearMocks();
});

beforeEach(async () => {
  backend.calls = [];
  // Back to the grid, whatever the previous test left open.
  await emit("return-to-grid");
  await flush();
});

const banner = {
  name: () => $(".tile-banner-name").textContent,
  trending: () => $(".tile-banner-trending"),
  backdrop: () => $<HTMLImageElement>(".tile-banner-backdrop"),
  art: () => $(".tile-banner-art"),
};

function focusTile(id: string): void {
  $<HTMLButtonElement>(`#grid [data-tile-id="${id}"]`).focus();
}

describe("startup", () => {
  it("applies the saved theme", () => {
    expect(document.documentElement.dataset.theme).toBe("light");
  });
});

describe("hero banner", () => {
  it("shows a tile's TMDB trending titles and artwork", () => {
    focusTile("alpha");
    expect(banner.name()).toBe("Alpha");
    expect(banner.trending().hidden).toBe(false);
    expect(banner.trending().textContent).toBe("Trending now: Show A · Show B");
    expect(banner.backdrop().hidden).toBe(false);
    expect(banner.backdrop().getAttribute("src")).toBe(
      "https://img.example.com/a.jpg",
    );
  });

  it("shows a Jellyfin tile's recently added titles", () => {
    focusTile("jelly");
    expect(banner.trending().textContent).toBe("Trending now: Home Movie");
    expect(banner.backdrop().getAttribute("src")).toBe(
      "https://jf.example.com/1.jpg",
    );
  });

  it("falls back to a gradient with no trending line for other tiles", () => {
    focusTile("alpha");
    focusTile("bravo");
    expect(banner.name()).toBe("Bravo");
    expect(banner.trending().hidden).toBe(true);
    expect(banner.backdrop().hidden).toBe(true);
    expect(banner.backdrop().hasAttribute("src")).toBe(false);
  });

  it("labels the Settings and Help pseudo-tiles", () => {
    focusTile("__settings__");
    expect(banner.name()).toBe("Settings");
    expect(banner.trending().hidden).toBe(true);
    focusTile("__help__");
    expect(banner.name()).toBe("Help");
  });

  it("is hidden while a panel is open", () => {
    focusTile("alpha");
    $<HTMLButtonElement>('#grid [data-tile-id="__help__"]').click();
    expect($("#tile-banner").classList.contains("is-visible")).toBe(false);
  });
});

describe("help view", () => {
  it("opens on the open-help event and lists every keyboard shortcut", async () => {
    await emit("open-help");
    expect($("#help").hidden).toBe(false);
    expect($("#grid").hidden).toBe(true);
    const rows = Array.from(document.querySelectorAll(".help-shortcuts tr"));
    expect(rows.map((r) => r.querySelector("kbd")!.textContent)).toEqual(
      keyboardShortcuts().map(([keys]) => keys),
    );
  });

  it("Back returns to the grid", async () => {
    await emit("open-help");
    $("#help-close").click();
    await flush();
    expect($("#help").hidden).toBe(true);
    expect($("#grid").hidden).toBe(false);
    expect(focusedTileId()).toBe("alpha");
  });
});

describe("return-to-grid event", () => {
  it("closes Settings", async () => {
    $<HTMLButtonElement>('#grid [data-tile-id="__settings__"]').click();
    await flush();
    expect($("#settings").hidden).toBe(false);
    await emit("return-to-grid");
    await flush();
    expect($("#settings").hidden).toBe(true);
    expect($("#grid").hidden).toBe(false);
  });

  it("closes Help", async () => {
    await emit("open-help");
    await emit("return-to-grid");
    await flush();
    expect($("#help").hidden).toBe(true);
    expect($("#grid").hidden).toBe(false);
  });

  it("refocuses the grid when already on it", async () => {
    focusTile("bravo");
    await emit("return-to-grid");
    expect(focusedTileId()).toBe("alpha");
  });
});
