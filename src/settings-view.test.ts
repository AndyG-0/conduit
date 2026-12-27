import { clearMocks } from "@tauri-apps/api/mocks";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  $,
  backend,
  bootApp,
  callsTo,
  flush,
  focusedTileId,
  installBackend,
  press,
  tile,
} from "./test/harness";
import type { FakeBackend } from "./test/harness";

let openSettings: () => void;

beforeAll(async () => {
  await bootApp();
  ({ openSettings } = await import("./settings-view"));
});

afterEach(() => {
  clearMocks();
});

async function open(overrides: Partial<FakeBackend> = {}): Promise<void> {
  installBackend(overrides);
  openSettings();
  await flush();
}

function settingsRowNames(): string[] {
  return Array.from(
    document.querySelectorAll("#settings .settings-row-name"),
  ).map((el) => el.textContent!);
}

function setValue(selector: string, value: string, event = "change"): void {
  const el = $<HTMLInputElement | HTMLSelectElement>(selector);
  el.value = value;
  el.dispatchEvent(new Event(event, { bubbles: true }));
}

function fillTileForm(fields: Record<string, string>): void {
  for (const [name, value] of Object.entries(fields)) {
    setValue(`#tile-form [name=${name}]`, value, "input");
  }
}

function submitTileForm(): void {
  $<HTMLFormElement>("#tile-form").requestSubmit();
}

function editButton(id: string): HTMLButtonElement {
  return $(`#settings .settings-edit[data-id="${id}"]`);
}

describe("loading", () => {
  it("shows the tile list and the saved preferences", async () => {
    await open({
      autostart: true,
      fullscreen: true,
      preferences: {
        screensaver_enabled: false,
        theme: "light",
        tmdb_api_key_set: true,
      },
    });

    expect($("#grid").hidden).toBe(true);
    expect($("#settings").hidden).toBe(false);
    expect(settingsRowNames()).toEqual(["Alpha", "Bravo", "Charlie", "Delta"]);
    expect($<HTMLInputElement>("#autostart-toggle").checked).toBe(true);
    expect($<HTMLInputElement>("#screensaver-toggle").checked).toBe(false);
    expect($<HTMLSelectElement>("#theme-select").value).toBe("light");
    expect($("#fullscreen-toggle").textContent).toBe("Exit full screen");
    expect($<HTMLInputElement>("#tmdb-key-input").placeholder).toMatch(/saved/);
    expect($("#tmdb-key-clear").hidden).toBe(false);
    // Starts on Back, with the add form empty.
    expect(document.activeElement).toBe($("#settings-close"));
    expect($("#tile-form h2").textContent).toBe("Add a service");
  });

  it("escapes tile names in the list", async () => {
    await open({ tiles: [tile("x", { name: "<b>bold</b>" })] });
    expect(settingsRowNames()).toEqual(["<b>bold</b>"]);
    expect($("#settings .settings-row-name").querySelector("b")).toBeNull();
  });
});

describe("tiles", () => {
  it("adds a tile from the form", async () => {
    await open();
    fillTileForm({
      name: "  Echo  ",
      base_url: "https://echo.example.com",
      allowed_domains: "cdn.echo.com, , login.echo.com",
    });
    submitTileForm();
    await flush();

    expect(callsTo("create_app")).toEqual([
      {
        input: {
          name: "Echo",
          base_url: "https://echo.example.com",
          allowed_domains: ["cdn.echo.com", "login.echo.com"],
          icon_slug: null,
        },
      },
    ]);
    expect(callsTo("set_jellyfin_api_key")).toHaveLength(0);
    expect(settingsRowNames()).toContain("Echo");
  });

  it("shows the error and keeps the form when create_app rejects", async () => {
    await open({ failures: { create_app: "URL must be https" } });
    fillTileForm({ name: "Echo", base_url: "https://echo.example.com" });
    submitTileForm();
    await flush();

    const error = $("#tile-form-error");
    expect(error.hidden).toBe(false);
    expect(error.textContent).toContain("URL must be https");
    expect($<HTMLInputElement>("#tile-form [name=name]").value).toBe("Echo");
    expect(settingsRowNames()).not.toContain("Echo");
  });

  it("edits a tile", async () => {
    await open();
    editButton("bravo").click();
    await flush();

    expect($("#tile-form h2").textContent).toBe("Edit Bravo");
    const nameInput = $<HTMLInputElement>("#tile-form [name=name]");
    expect(nameInput.value).toBe("Bravo");
    expect(document.activeElement).toBe(nameInput);

    fillTileForm({ name: "Bravo Plus" });
    submitTileForm();
    await flush();

    expect(callsTo("update_app")).toEqual([
      {
        id: "bravo",
        input: {
          name: "Bravo Plus",
          base_url: "https://bravo.example.com",
          allowed_domains: [],
          icon_slug: null,
        },
      },
    ]);
    expect(settingsRowNames()).toContain("Bravo Plus");
    // Saving returns to the add form.
    expect($("#tile-form h2").textContent).toBe("Add a service");
  });

  it("cancelling an edit goes back to the add form without saving", async () => {
    await open();
    editButton("alpha").click();
    await flush();
    $("#tile-form-cancel").click();
    await flush();
    expect($("#tile-form h2").textContent).toBe("Add a service");
    expect(callsTo("update_app")).toHaveLength(0);
  });

  it("removes a tile", async () => {
    await open();
    $(`#settings .settings-remove[data-id="charlie"]`).click();
    await flush();
    expect(callsTo("delete_app")).toEqual([{ id: "charlie" }]);
    expect(settingsRowNames()).toEqual(["Alpha", "Bravo", "Delta"]);
  });

  it("only offers the Jellyfin key field for a Jellyfin-named tile, and saves it separately", async () => {
    await open();
    const wrap = $("#jellyfin-field-wrap");
    expect(wrap.hidden).toBe(true);
    fillTileForm({ name: "My Jellyfin", base_url: "https://jf.example.com" });
    expect(wrap.hidden).toBe(false);
    fillTileForm({ jellyfin_api_key: " secret-key " });
    submitTileForm();
    await flush();

    const [created] = callsTo("create_app");
    expect(created.input).not.toHaveProperty("jellyfin_api_key");
    const newId = backend.tiles[backend.tiles.length - 1].id;
    expect(callsTo("set_jellyfin_api_key")).toEqual([
      { tileId: newId, apiKey: "secret-key" },
    ]);
    // Fetches the new tile's banner straight away.
    expect(callsTo("fetch_jellyfin_banner")).toEqual([
      { tileId: newId, baseUrl: "https://jf.example.com" },
    ]);
  });
});

describe("blocked domains", () => {
  const blocked = (): Partial<FakeBackend> => ({
    blockedDomains: { alpha: ["sso.example.net", "ads.example.org"] },
  });

  it("lists a tile's blocked domains while editing it", async () => {
    await open(blocked());
    editButton("alpha").click();
    await flush();
    const domains = Array.from(
      document.querySelectorAll(".tile-form-blocked-list span"),
    ).map((el) => el.textContent);
    expect(domains).toEqual(["sso.example.net", "ads.example.org"]);
  });

  it("Allow adds the domain to the tile and dismisses it", async () => {
    await open(blocked());
    editButton("alpha").click();
    await flush();
    $(`.blocked-allow[data-domain="sso.example.net"]`).click();
    await flush();

    expect(callsTo("update_app")).toEqual([
      {
        id: "alpha",
        input: {
          name: "Alpha",
          base_url: "https://alpha.example.com",
          allowed_domains: ["sso.example.net"],
          icon_slug: null,
        },
      },
    ]);
    expect(callsTo("dismiss_blocked_domain")).toEqual([
      { tileId: "alpha", domain: "sso.example.net" },
    ]);
    // Still editing the same tile, with the allowed domain gone from the list.
    expect($("#tile-form h2").textContent).toBe("Edit Alpha");
    expect(document.querySelector(`[data-domain="sso.example.net"]`)).toBe(
      null,
    );
    expect($<HTMLInputElement>("#tile-form [name=allowed_domains]").value).toBe(
      "sso.example.net",
    );
  });

  it("Dismiss drops the domain without allowing it", async () => {
    await open(blocked());
    editButton("alpha").click();
    await flush();
    $(`.blocked-dismiss[data-domain="ads.example.org"]`).click();
    await flush();

    expect(callsTo("update_app")).toHaveLength(0);
    expect(callsTo("dismiss_blocked_domain")).toEqual([
      { tileId: "alpha", domain: "ads.example.org" },
    ]);
  });
});

describe("preferences", () => {
  it("saves the screensaver toggle", async () => {
    await open();
    $("#screensaver-toggle").click();
    await flush();
    expect(callsTo("set_screensaver_enabled")).toEqual([{ enabled: false }]);
    expect($("#screensaver-error").hidden).toBe(true);
  });

  it("reverts the screensaver toggle and explains when saving fails", async () => {
    await open({ failures: { set_screensaver_enabled: "store locked" } });
    const toggle = $<HTMLInputElement>("#screensaver-toggle");
    toggle.click();
    await flush();
    expect(toggle.checked).toBe(true);
    const error = $("#screensaver-error");
    expect(error.hidden).toBe(false);
    expect(error.textContent).toContain("store locked");
  });

  it("applies and saves a theme change", async () => {
    await open();
    setValue("#theme-select", "light");
    await flush();
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(callsTo("set_theme")).toEqual([{ theme: "light" }]);
  });

  it("reverts the theme when saving it fails", async () => {
    await open({ failures: { set_theme: "nope" } });
    setValue("#theme-select", "light");
    await flush();
    expect($<HTMLSelectElement>("#theme-select").value).toBe("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect($("#theme-error").textContent).toContain("nope");
  });

  it("toggles launch at login through the autostart plugin", async () => {
    await open();
    $("#autostart-toggle").click();
    await flush();
    expect(backend.autostart).toBe(true);
    $("#autostart-toggle").click();
    await flush();
    expect(backend.autostart).toBe(false);
  });

  // Windows: the plugin rejects when the registry's `Run` key doesn't exist.
  it("still renders when launch at login can't be read", async () => {
    // An earlier test's Settings would otherwise still be in the panel.
    $("#settings").replaceChildren();
    await open({
      autostart: true,
      failures: { "plugin:autostart|is_enabled": "os error 2" },
    });
    expect($("#settings-close")).not.toBeNull();
    expect($<HTMLInputElement>("#autostart-toggle").checked).toBe(false);
  });

  it("reverts launch at login when the plugin rejects", async () => {
    await open({ failures: { "plugin:autostart|enable": "denied" } });
    const toggle = $<HTMLInputElement>("#autostart-toggle");
    toggle.click();
    await flush();
    expect(toggle.checked).toBe(false);
    expect($("#autostart-error").textContent).toContain("denied");
  });

  it("toggles fullscreen and relabels the button", async () => {
    await open();
    $("#fullscreen-toggle").click();
    await flush();
    expect(callsTo("toggle_fullscreen")).toHaveLength(1);
    expect($("#fullscreen-toggle").textContent).toBe("Exit full screen");
  });
});

describe("TMDB API key", () => {
  it("saves a key, never redisplays it, and refreshes trending", async () => {
    await open();
    setValue("#tmdb-key-input", "  abc123  ");
    await flush();

    expect(callsTo("set_tmdb_api_key")).toEqual([{ apiKey: "abc123" }]);
    const input = $<HTMLInputElement>("#tmdb-key-input");
    expect(input.value).toBe("");
    expect(input.placeholder).toMatch(/saved/);
    expect($("#tmdb-key-clear").hidden).toBe(false);
    expect($("#tmdb-key-status").textContent).toBe("Saved");
    expect(callsTo("fetch_trending_catalog")).toHaveLength(1);
  });

  it("ignores a blanked field instead of clearing the saved key", async () => {
    await open({
      preferences: {
        screensaver_enabled: true,
        theme: "dark",
        tmdb_api_key_set: true,
      },
    });
    setValue("#tmdb-key-input", "   ");
    await flush();
    expect(callsTo("set_tmdb_api_key")).toHaveLength(0);
  });

  it("clears a saved key", async () => {
    await open({
      preferences: {
        screensaver_enabled: true,
        theme: "dark",
        tmdb_api_key_set: true,
      },
    });
    $("#tmdb-key-clear").click();
    await flush();
    expect(callsTo("set_tmdb_api_key")).toEqual([{ apiKey: null }]);
    expect($("#tmdb-key-clear").hidden).toBe(true);
    expect($("#tmdb-key-status").textContent).toBe("Cleared");
  });

  it("shows an error when saving the key fails", async () => {
    await open({ failures: { set_tmdb_api_key: "keychain unavailable" } });
    setValue("#tmdb-key-input", "abc123");
    await flush();
    const error = $("#tmdb-key-error");
    expect(error.hidden).toBe(false);
    expect(error.textContent).toContain("keychain unavailable");
  });
});

describe("closing", () => {
  beforeEach(async () => {
    await open();
  });

  it("Back returns to the grid and refocuses it", async () => {
    $("#settings-close").click();
    await flush();
    expect($("#settings").hidden).toBe(true);
    expect($("#grid").hidden).toBe(false);
    expect(focusedTileId()).toBe("alpha");
  });

  it("Escape returns to the grid", async () => {
    press("Escape");
    await flush();
    expect($("#settings").hidden).toBe(true);
    expect($("#grid").hidden).toBe(false);
  });
});
