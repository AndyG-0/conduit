import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyTheme,
  type AppTileView,
  type Preferences,
} from "@conduit/shared";
import { preferencesApi, tilesApi } from "./api-client";
import { refreshJellyfinBanner } from "./jellyfin";
import { focusGrid, hideTileBanner, renderGrid } from "./main";
import { refreshTrendingCatalog } from "./trending";

// main.ts bootstraps the whole app on import; settings-view only needs these
// three hooks from it.
vi.mock("./main", () => ({
  renderGrid: vi.fn(() => Promise.resolve()),
  focusGrid: vi.fn(),
  hideTileBanner: vi.fn(),
}));
vi.mock("./api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./api-client")>()),
  tilesApi: {
    list: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    setJellyfinKey: vi.fn(),
  },
  preferencesApi: {
    get: vi.fn(),
    setScreensaverEnabled: vi.fn(),
    setTheme: vi.fn(),
    setTmdbApiKey: vi.fn(),
  },
}));
vi.mock("./trending", () => ({
  refreshTrendingCatalog: vi.fn(() => Promise.resolve()),
}));
vi.mock("./jellyfin", () => ({
  refreshJellyfinBanner: vi.fn(() => Promise.resolve()),
}));
// jsdom has no matchMedia, which the real applyTheme needs for "system".
vi.mock("@conduit/shared", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@conduit/shared")>()),
  applyTheme: vi.fn(),
}));

const tiles = vi.mocked(tilesApi);
const prefsApi = vi.mocked(preferencesApi);

const plex: AppTileView = {
  id: "plex",
  name: "Plex <b>",
  base_url: "https://plex.tv",
  icon_slug: null,
  jellyfin_api_key_set: false,
};
const jellyfin: AppTileView = {
  id: "jf",
  name: "Jellyfin",
  base_url: "http://jellyfin.local",
  icon_slug: null,
  jellyfin_api_key_set: true,
};
const preferences = (): Preferences => ({
  screensaver_enabled: true,
  theme: "dark",
  tmdb_api_key_set: false,
});

let settings: typeof import("./settings-view");
let grid: HTMLElement;
let panel: HTMLElement;

beforeAll(async () => {
  // settings-view looks up #grid and #settings when it's first imported.
  document.body.innerHTML = `<div id="grid"></div><div id="settings" hidden></div>`;
  grid = document.querySelector("#grid")!;
  panel = document.querySelector("#settings")!;
  settings = await import("./settings-view");
});

beforeEach(() => {
  vi.clearAllMocks();
  panel.innerHTML = "";
  panel.hidden = true;
  grid.hidden = false;
  tiles.list.mockResolvedValue([plex, jellyfin]);
  prefsApi.get.mockResolvedValue(preferences());
});

function $<T extends Element = HTMLElement>(selector: string): T {
  return panel.querySelector<T>(selector)!;
}

async function open(): Promise<void> {
  settings.openSettings();
  await vi.waitFor(() => expect($("#tile-form")).not.toBeNull());
}

/** Waits for the next render to replace the form currently on screen. */
async function rerendered(): Promise<void> {
  const before = $("#tile-form");
  await vi.waitFor(() => {
    expect($("#tile-form")).not.toBe(before);
    expect($("#tile-form")).not.toBeNull();
  });
}

function fill(name: string, value: string): void {
  const input = $<HTMLInputElement>(`[name=${name}]`);
  input.value = value;
  input.dispatchEvent(new Event("input"));
}

function submitForm(): void {
  $("#tile-form").dispatchEvent(new Event("submit", { cancelable: true }));
}

function change(selector: string): void {
  $(selector).dispatchEvent(new Event("change"));
}

describe("open / close", () => {
  it("swaps the grid for the panel and lists tiles with escaped names", async () => {
    await open();

    expect(grid.hidden).toBe(true);
    expect(panel.hidden).toBe(false);
    expect(hideTileBanner).toHaveBeenCalled();
    const names = [...panel.querySelectorAll(".settings-row-name")].map(
      (n) => n.textContent,
    );
    expect(names).toEqual(["Plex <b>", "Jellyfin"]);
    expect(panel.querySelector(".settings-row-name b")).toBeNull();
    expect($<HTMLSelectElement>("#theme-select").value).toBe("dark");
    expect($<HTMLInputElement>("#screensaver-toggle").checked).toBe(true);
    expect($("#tile-form h2").textContent).toBe("Add a service");
  });

  it("Back closes settings and re-renders the grid", async () => {
    await open();

    $("#settings-close").click();

    expect(panel.hidden).toBe(true);
    expect(grid.hidden).toBe(false);
    expect(renderGrid).toHaveBeenCalled();
    await vi.waitFor(() => expect(focusGrid).toHaveBeenCalled());
  });

  it("Escape closes settings only while it's open", async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(renderGrid).not.toHaveBeenCalled();

    await open();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));

    expect(panel.hidden).toBe(true);
    expect(renderGrid).toHaveBeenCalledTimes(1);
  });
});

describe("tile form", () => {
  it("adds a tile with trimmed fields and no Jellyfin key call when blank", async () => {
    tiles.create.mockResolvedValue({ ...plex, id: "new" });
    await open();

    fill("name", "  Plex  ");
    fill("base_url", " https://plex.tv ");
    submitForm();
    await rerendered();

    expect(tiles.create).toHaveBeenCalledWith({
      name: "Plex",
      base_url: "https://plex.tv",
      icon_slug: null,
    });
    expect(tiles.setJellyfinKey).not.toHaveBeenCalled();
    expect(tiles.update).not.toHaveBeenCalled();
  });

  it("passes a chosen icon override through", async () => {
    tiles.create.mockResolvedValue(plex);
    await open();
    const select = $<HTMLSelectElement>("[name=icon_slug]");
    const slug = select.options[1].value;

    fill("name", "Thing");
    fill("base_url", "https://thing.example");
    select.value = slug;
    submitForm();
    await rerendered();

    expect(tiles.create).toHaveBeenCalledWith(
      expect.objectContaining({ icon_slug: slug }),
    );
  });

  it("shows the Jellyfin key field only for a Jellyfin-named tile", async () => {
    await open();
    const wrap = $("#jellyfin-field-wrap");
    expect(wrap.hidden).toBe(true);

    fill("name", "my jellyfin box");
    expect(wrap.hidden).toBe(false);

    fill("name", "Media Server");
    expect(wrap.hidden).toBe(true);
  });

  it("saves a Jellyfin key separately after creating the tile, then refreshes its banner", async () => {
    const created = { ...jellyfin, id: "jf2", jellyfin_api_key_set: false };
    tiles.create.mockResolvedValue(created);
    tiles.setJellyfinKey.mockResolvedValue(undefined);
    await open();

    fill("name", "Jellyfin");
    fill("base_url", "http://jf.local");
    fill("jellyfin_api_key", " abc123 ");
    submitForm();
    await rerendered();

    expect(tiles.create).toHaveBeenCalledWith(
      expect.not.objectContaining({ jellyfin_api_key: expect.anything() }),
    );
    expect(tiles.setJellyfinKey).toHaveBeenCalledWith("jf2", "abc123");
    expect(refreshJellyfinBanner).toHaveBeenCalledWith(
      { ...created, jellyfin_api_key_set: true },
      expect.any(Function),
    );
  });

  it("edits an existing tile via update", async () => {
    tiles.update.mockResolvedValue(jellyfin);
    await open();

    $<HTMLButtonElement>('.settings-edit[data-id="jf"]').click();
    await vi.waitFor(() =>
      expect($("#tile-form h2").textContent).toBe("Edit Jellyfin"),
    );
    expect($<HTMLInputElement>("[name=name]").value).toBe("Jellyfin");
    expect($("#jellyfin-field-wrap").hidden).toBe(false);
    expect($<HTMLInputElement>("[name=jellyfin_api_key]").placeholder).toMatch(
      /Key saved/,
    );

    fill("base_url", "http://jellyfin.lan");
    submitForm();
    await rerendered();

    expect(tiles.update).toHaveBeenCalledWith("jf", {
      name: "Jellyfin",
      base_url: "http://jellyfin.lan",
      icon_slug: null,
    });
    expect(tiles.create).not.toHaveBeenCalled();
  });

  it("shows the error and keeps the form when saving fails", async () => {
    tiles.create.mockRejectedValue(new Error("base_url must be http(s)"));
    await open();

    fill("name", "Bad");
    fill("base_url", "https://bad.example");
    submitForm();

    const errorEl = $("#tile-form-error");
    await vi.waitFor(() => expect(errorEl.hidden).toBe(false));
    expect(errorEl.textContent).toContain("base_url must be http(s)");
    expect($<HTMLInputElement>("[name=name]").value).toBe("Bad");
  });

  it("removes a tile and re-renders", async () => {
    tiles.remove.mockResolvedValue(undefined);
    await open();

    $<HTMLButtonElement>('.settings-remove[data-id="plex"]').click();
    await rerendered();

    expect(tiles.remove).toHaveBeenCalledWith("plex");
    expect(tiles.list).toHaveBeenCalledTimes(2);
  });
});

describe("preferences", () => {
  it("saves the screensaver toggle", async () => {
    prefsApi.setScreensaverEnabled.mockResolvedValue(preferences());
    await open();
    const box = $<HTMLInputElement>("#screensaver-toggle");

    box.checked = false;
    change("#screensaver-toggle");

    await vi.waitFor(() =>
      expect(prefsApi.setScreensaverEnabled).toHaveBeenCalledWith(false),
    );
    expect(box.checked).toBe(false);
    expect($("#screensaver-error").hidden).toBe(true);
  });

  it("reverts the screensaver toggle and shows an error when saving fails", async () => {
    prefsApi.setScreensaverEnabled.mockRejectedValue(new Error("offline"));
    await open();
    const box = $<HTMLInputElement>("#screensaver-toggle");

    box.checked = false;
    change("#screensaver-toggle");

    const errorEl = $("#screensaver-error");
    await vi.waitFor(() => expect(errorEl.hidden).toBe(false));
    expect(box.checked).toBe(true);
    expect(errorEl.textContent).toContain("Couldn't change screensaver");
  });

  it("applies and saves a theme change", async () => {
    prefsApi.setTheme.mockResolvedValue(preferences());
    await open();

    $<HTMLSelectElement>("#theme-select").value = "light";
    change("#theme-select");

    expect(applyTheme).toHaveBeenCalledWith("light");
    await vi.waitFor(() =>
      expect(prefsApi.setTheme).toHaveBeenCalledWith("light"),
    );
  });

  it("reverts the theme and shows an error when saving fails", async () => {
    prefsApi.setTheme.mockRejectedValue(new Error("offline"));
    await open();
    const select = $<HTMLSelectElement>("#theme-select");

    select.value = "light";
    change("#theme-select");

    const errorEl = $("#theme-error");
    await vi.waitFor(() => expect(errorEl.hidden).toBe(false));
    expect(select.value).toBe("dark");
    expect(vi.mocked(applyTheme).mock.calls).toEqual([["light"], ["dark"]]);
    expect(errorEl.textContent).toContain("Couldn't change theme");
  });

  it("ignores a blank TMDB key instead of clearing the saved one", async () => {
    await open();

    $<HTMLInputElement>("#tmdb-key-input").value = "   ";
    change("#tmdb-key-input");

    expect(prefsApi.setTmdbApiKey).not.toHaveBeenCalled();
  });

  it("saves a TMDB key, clears the field and refreshes trending", async () => {
    prefsApi.setTmdbApiKey.mockResolvedValue({
      ...preferences(),
      tmdb_api_key_set: true,
    });
    await open();
    const input = $<HTMLInputElement>("#tmdb-key-input");
    expect(input.placeholder).toMatch(/Optional/);

    input.value = " tmdb-key ";
    change("#tmdb-key-input");

    const status = $("#tmdb-key-status");
    await vi.waitFor(() => expect(status.hidden).toBe(false));
    expect(prefsApi.setTmdbApiKey).toHaveBeenCalledWith("tmdb-key");
    expect(refreshTrendingCatalog).toHaveBeenCalled();
    expect(status.textContent).toBe("Saved");
    expect(input.value).toBe("");
    expect(input.placeholder).toMatch(/API key saved/);
  });

  it("shows an error when the TMDB key can't be saved", async () => {
    prefsApi.setTmdbApiKey.mockRejectedValue(new Error("offline"));
    await open();

    $<HTMLInputElement>("#tmdb-key-input").value = "tmdb-key";
    change("#tmdb-key-input");

    const errorEl = $("#tmdb-key-error");
    await vi.waitFor(() => expect(errorEl.hidden).toBe(false));
    expect(errorEl.textContent).toContain("Couldn't save TMDB API key");
    expect(refreshTrendingCatalog).not.toHaveBeenCalled();
  });
});
