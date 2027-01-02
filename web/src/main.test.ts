import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { AppTileView, Preferences, TrendingBanner } from "@conduit/shared";
import indexHtml from "../index.html?raw";
import {
  authApi,
  preferencesApi,
  proxyApi,
  tilesApi,
  UNAUTHENTICATED_EVENT,
} from "./api-client";

vi.mock("./api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./api-client")>();
  return {
    ...actual,
    authApi: {
      status: vi.fn(),
      setup: vi.fn(),
      login: vi.fn(),
      logout: vi.fn(),
    },
    tilesApi: {
      list: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
      reorder: vi.fn(),
      setJellyfinKey: vi.fn(),
    },
    preferencesApi: {
      get: vi.fn(),
      setScreensaverEnabled: vi.fn(),
      setTheme: vi.fn(),
      setTmdbApiKey: vi.fn(),
    },
    proxyApi: {
      trending: vi.fn(),
      jellyfinBanner: vi.fn(),
      faviconUrl: (id: string) => `/api/proxy/favicon/${id}`,
    },
  };
});

const auth = vi.mocked(authApi);
const tiles = vi.mocked(tilesApi);
const prefs = vi.mocked(preferencesApi);
const proxy = vi.mocked(proxyApi);

function tile(id: string, overrides: Partial<AppTileView> = {}): AppTileView {
  return {
    id,
    name: id[0].toUpperCase() + id.slice(1),
    base_url: `https://${id}.example.com`,
    icon_slug: null,
    jellyfin_api_key_set: false,
    ...overrides,
  };
}

const defaultTiles = (): AppTileView[] => [
  tile("alpha"),
  tile("bravo"),
  tile("charlie"),
  tile("delta"),
];

const defaultPrefs = (overrides: Partial<Preferences> = {}): Preferences => ({
  screensaver_enabled: true,
  theme: "dark",
  tmdb_api_key_set: false,
  ...overrides,
});

function $<T extends Element = HTMLElement>(selector: string): T {
  const el = document.querySelector<T>(selector);
  if (!el) throw new Error(`no element matches ${selector}`);
  return el;
}

function gridTileIds(): string[] {
  return Array.from(document.querySelectorAll<HTMLElement>("#grid .tile")).map(
    (el) => el.dataset.tileId!,
  );
}

function focusedTileId(): string | undefined {
  return (document.activeElement as HTMLElement | null)?.dataset.tileId;
}

function press(key: string, init: KeyboardEventInit = {}): void {
  window.dispatchEvent(
    new KeyboardEvent("keydown", { key, bubbles: true, ...init }),
  );
}

function pointerEvent(
  type: string,
  init: {
    button?: number;
    pointerId?: number;
    clientX?: number;
    clientY?: number;
  } = {},
): Event {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    button: init.button ?? 0,
    clientX: init.clientX ?? 0,
    clientY: init.clientY ?? 0,
  });
  Object.defineProperty(event, "pointerId", {
    value: init.pointerId ?? 1,
  });
  return event;
}

async function flush(): Promise<void> {
  for (let i = 0; i < 10; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

/** Lays the grid out as a `columns`-wide grid of 100x100 cells so spatial
 * navigation and drag hit-testing work under jsdom. */
function layOutGrid(columns = 3): void {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      const els = Array.from(document.querySelectorAll("#grid .tile"));
      const index = els.indexOf(this);
      if (index === -1) return new DOMRect(0, 0, 0, 0);
      return new DOMRect(
        (index % columns) * 100,
        Math.floor(index / columns) * 100,
        100,
        100,
      );
    },
  );
}

let canHover = true;
let main: typeof import("./main");
let fakeLocation: { href: string };

beforeAll(async () => {
  fakeLocation = { href: "http://localhost/" };
  vi.stubGlobal("location", fakeLocation);
  vi.stubGlobal(
    "matchMedia",
    (query: string): MediaQueryList =>
      ({
        matches:
          query === "(hover: hover) and (pointer: fine)" ? canHover : false,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  );
  Object.defineProperty(navigator, "getGamepads", {
    configurable: true,
    value: () => [],
  });

  const doc = new DOMParser().parseFromString(indexHtml, "text/html");
  document.body.innerHTML = doc.body.innerHTML;

  auth.status.mockResolvedValue({ needsSetup: false, authenticated: true });
  tiles.list.mockResolvedValue(defaultTiles());
  prefs.get.mockResolvedValue(defaultPrefs());
  proxy.trending.mockResolvedValue({});
  proxy.jellyfinBanner.mockResolvedValue(null);

  main = await import("./main");
  window.dispatchEvent(new Event("DOMContentLoaded"));
  await flush();
});

beforeEach(async () => {
  vi.clearAllMocks();
  canHover = true;
  fakeLocation.href = "http://localhost/";
  $("#auth").hidden = true;
  $("#grid").hidden = false;
  $("#settings").hidden = true;
  $("#help").hidden = true;
  $("#nav-toast").hidden = true;
  tiles.list.mockResolvedValue(defaultTiles());
  prefs.get.mockResolvedValue(defaultPrefs());
  proxy.trending.mockResolvedValue({});
  proxy.jellyfinBanner.mockResolvedValue(null);
  layOutGrid(3);
  await main.renderGrid();
});

describe("auth gate and re-authentication", () => {
  it("shows the login gate on UNAUTHENTICATED_EVENT and does not duplicate key listeners after re-login", async () => {
    auth.login.mockResolvedValue({ needsSetup: false, authenticated: true });
    tiles.remove.mockResolvedValue(undefined);

    window.dispatchEvent(new Event(UNAUTHENTICATED_EVENT));

    expect($("#auth").hidden).toBe(false);
    expect($("#grid").hidden).toBe(true);
    expect($("#settings").hidden).toBe(true);
    expect($("#help").hidden).toBe(true);
    expect($(".auth-copy").textContent).toContain("Enter the passphrase");

    $<HTMLInputElement>(".auth-input").value = "secret";
    $<HTMLFormElement>(".auth-form").dispatchEvent(
      new Event("submit", { cancelable: true }),
    );
    await flush();

    expect($("#auth").hidden).toBe(true);
    expect($("#grid").hidden).toBe(false);
    expect(focusedTileId()).toBe("alpha");

    // Verify only one keydown listener is active (a duplicate would fire
    // DELETE twice on a single Enter confirmation).
    press("e");
    press("Delete");
    press("Enter");
    await flush();
    expect(tiles.remove).toHaveBeenCalledTimes(1);
    expect(tiles.remove).toHaveBeenCalledWith("alpha");
  });

  it("refreshes the focused tile's banner when trending data arrives after login", async () => {
    const banner: TrendingBanner = {
      backdrop_url: "https://img.example/alpha.jpg",
      titles: ["Show One", "Show Two"],
    };
    auth.login.mockResolvedValue({ needsSetup: false, authenticated: true });
    prefs.get.mockResolvedValue(defaultPrefs({ tmdb_api_key_set: true }));
    proxy.trending.mockResolvedValue({ alpha: banner });

    window.dispatchEvent(new Event(UNAUTHENTICATED_EVENT));
    $<HTMLInputElement>(".auth-input").value = "secret";
    $<HTMLFormElement>(".auth-form").dispatchEvent(
      new Event("submit", { cancelable: true }),
    );
    await flush();

    const backdrop = $<HTMLImageElement>(".tile-banner-backdrop");
    expect(backdrop.hidden).toBe(false);
    expect(backdrop.getAttribute("src")).toBe("https://img.example/alpha.jpg");
    expect($(".tile-banner-trending").textContent).toBe(
      "Trending now: Show One · Show Two",
    );
    expect($<HTMLElement>(".tile-banner-trending").hidden).toBe(false);
  });
});

describe("renderGrid and banner", () => {
  it("renders tiles in order followed by Settings and Help, focusing the first", () => {
    expect(gridTileIds()).toEqual([
      "alpha",
      "bravo",
      "charlie",
      "delta",
      "__settings__",
      "__help__",
    ]);
    expect(focusedTileId()).toBe("alpha");
    expect($(".tile-banner-name").textContent).toBe("Alpha");
  });

  it("escapes tile names in the grid and delete confirmation", async () => {
    tiles.list.mockResolvedValue([
      tile("x", { name: '"><img src=x onerror=1>' }),
    ]);
    await main.renderGrid();
    const payload = '"><img src=x onerror=1>';

    const name = $("#grid .tile .tile-name");
    expect(name.textContent).toBe(payload);
    expect(name.querySelector("img")).toBeNull();

    const badge = $("#grid .tile .tile-delete-badge");
    expect(badge.getAttribute("aria-label")).toBe(`Remove ${payload}`);
    expect(badge.querySelector("img")).toBeNull();

    const confirm = $("#grid .tile .tile-delete-confirm");
    expect(confirm.textContent).toContain(`Remove ${payload}?`);
    expect(confirm.querySelector("img")).toBeNull();
    expect($("#grid .tile").querySelectorAll("img[onerror]")).toHaveLength(0);
  });

  it("shows Settings and Help banner content with fallback art when focused", () => {
    $('[data-tile-id="__settings__"]').dispatchEvent(
      new Event("focusin", { bubbles: true }),
    );
    expect($(".tile-banner-name").textContent).toBe("Settings");
    expect($<HTMLImageElement>(".tile-banner-backdrop").hidden).toBe(true);
    expect($<HTMLElement>(".tile-banner-trending").hidden).toBe(true);

    $('[data-tile-id="__help__"]').dispatchEvent(
      new Event("focusin", { bubbles: true }),
    );
    expect($(".tile-banner-name").textContent).toBe("Help");
  });

  it("updates banner on hover and reverts to the focused tile or hides on mouseleave", () => {
    const bravo = $<HTMLButtonElement>('[data-tile-id="bravo"]');
    bravo.dispatchEvent(new Event("mouseenter"));
    expect($(".tile-banner-name").textContent).toBe("Bravo");

    bravo.dispatchEvent(new Event("mouseleave"));
    expect($(".tile-banner-name").textContent).toBe("Alpha");

    (document.activeElement as HTMLElement | null)?.blur();
    bravo.dispatchEvent(new Event("mouseleave"));
    expect($("#tile-banner").classList.contains("is-visible")).toBe(false);
  });

  it("does not attach hover banner listeners on touch devices", async () => {
    canHover = false;
    await main.renderGrid();

    const bravo = $<HTMLButtonElement>('[data-tile-id="bravo"]');
    bravo.dispatchEvent(new Event("mouseenter"));
    expect($(".tile-banner-name").textContent).toBe("Alpha");
  });
});

describe("launching tiles", () => {
  it("shows the browser-back toast and navigates after 400ms", async () => {
    $<HTMLButtonElement>('[data-tile-id="bravo"]').click();

    const toast = $<HTMLElement>("#nav-toast");
    expect(toast.hidden).toBe(false);
    expect(toast.textContent).toContain("Press Back in your browser");
    expect(fakeLocation.href).toBe("http://localhost/");

    await vi.waitFor(
      () => expect(fakeLocation.href).toBe("https://bravo.example.com"),
      { timeout: 2000 },
    );
  });
});

describe("keyboard navigation and shortcuts", () => {
  it("moves focus spatially with arrow keys and stays put at edges", () => {
    press("ArrowRight");
    expect(focusedTileId()).toBe("bravo");
    press("ArrowDown");
    expect(focusedTileId()).toBe("__settings__");
    press("ArrowLeft");
    expect(focusedTileId()).toBe("delta");
    press("ArrowUp");
    expect(focusedTileId()).toBe("alpha");

    press("ArrowLeft");
    press("ArrowUp");
    expect(focusedTileId()).toBe("alpha");
  });

  it("launches the focused tile on Enter", async () => {
    press("ArrowRight");
    press("Enter");
    await vi.waitFor(
      () => expect(fakeLocation.href).toBe("https://bravo.example.com"),
      { timeout: 2000 },
    );
  });

  it("toggles fullscreen on Cmd/Ctrl+Enter", async () => {
    const requestFullscreen = vi.fn().mockRejectedValue(new Error("denied"));
    const exitFullscreen = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(document.documentElement, "requestFullscreen", {
      configurable: true,
      value: requestFullscreen,
    });
    Object.defineProperty(document, "exitFullscreen", {
      configurable: true,
      value: exitFullscreen,
    });
    Object.defineProperty(document, "fullscreenElement", {
      configurable: true,
      get: () => null,
    });

    press("Enter", { ctrlKey: true });
    await flush();
    expect(requestFullscreen).toHaveBeenCalledTimes(1);

    Object.defineProperty(document, "fullscreenElement", {
      configurable: true,
      get: () => document.documentElement,
    });
    press("Enter", { metaKey: true });
    expect(exitFullscreen).toHaveBeenCalledTimes(1);
  });

  it("opens Help on ? and closes via Back button or Escape", async () => {
    press("?");
    expect($("#help").hidden).toBe(false);
    expect($("#grid").hidden).toBe(true);

    $("#help-close").click();
    await flush();
    expect($("#help").hidden).toBe(true);
    expect($("#grid").hidden).toBe(false);
    expect(focusedTileId()).toBe("alpha");

    $<HTMLButtonElement>('[data-tile-id="__help__"]').click();
    expect($("#help").hidden).toBe(false);
    press("Escape");
    await flush();
    expect($("#help").hidden).toBe(true);
    expect($("#grid").hidden).toBe(false);
  });

  it("opens Settings via the Settings tile and closes on Escape", async () => {
    $<HTMLButtonElement>('[data-tile-id="__settings__"]').click();
    await flush();
    expect($("#settings").hidden).toBe(false);
    expect($("#grid").hidden).toBe(true);

    press("Escape");
    await flush();
    expect($("#settings").hidden).toBe(true);
    expect($("#grid").hidden).toBe(false);
  });
});

describe("edit mode", () => {
  it("E grabs the focused tile, arrows reorder it, and Escape saves the order", async () => {
    tiles.reorder.mockResolvedValue(undefined);

    press("e");
    expect($("#grid").classList.contains("is-editing")).toBe(true);
    expect($('[data-tile-id="alpha"]').classList.contains("is-grabbed")).toBe(
      true,
    );

    press("ArrowRight");
    press("ArrowDown");
    expect(gridTileIds().slice(0, 4)).toEqual([
      "bravo",
      "delta",
      "charlie",
      "alpha",
    ]);
    expect(focusedTileId()).toBe("alpha");

    tiles.list.mockResolvedValue([
      tile("bravo"),
      tile("delta"),
      tile("charlie"),
      tile("alpha"),
    ]);
    press("Escape");
    await flush();

    expect(tiles.reorder).toHaveBeenCalledWith([
      "bravo",
      "delta",
      "charlie",
      "alpha",
    ]);
    expect($("#grid").classList.contains("is-editing")).toBe(false);
    expect(gridTileIds().slice(0, 4)).toEqual([
      "bravo",
      "delta",
      "charlie",
      "alpha",
    ]);
  });

  it("never swaps a tile with Settings or Help pseudo-tiles", async () => {
    tiles.list.mockResolvedValue([
      tile("alpha"),
      tile("bravo"),
      tile("charlie"),
    ]);
    await main.renderGrid();

    press("e");
    press("ArrowDown");
    expect(gridTileIds()).toEqual([
      "alpha",
      "bravo",
      "charlie",
      "__settings__",
      "__help__",
    ]);
  });

  it("Enter releases and re-grabs a tile, and clicks do not launch while editing", () => {
    press("e");
    $<HTMLButtonElement>('[data-tile-id="bravo"]').click();
    expect($<HTMLElement>("#nav-toast").hidden).toBe(true);
    expect(fakeLocation.href).toBe("http://localhost/");

    press("Enter");
    expect($('[data-tile-id="alpha"]').classList.contains("is-grabbed")).toBe(
      false,
    );
    press("ArrowRight");
    expect(gridTileIds()[0]).toBe("alpha");

    press("Enter");
    expect($('[data-tile-id="alpha"]').classList.contains("is-grabbed")).toBe(
      true,
    );
  });

  it("re-renders from server truth when saving the reorder fails", async () => {
    tiles.reorder.mockRejectedValue(new Error("disk full"));

    press("e");
    press("ArrowRight");
    press("Escape");
    await flush();

    expect(tiles.reorder).toHaveBeenCalledTimes(1);
    expect($("#grid").classList.contains("is-editing")).toBe(false);
    expect(gridTileIds()[0]).toBe("alpha");
  });

  it("exits edit mode on pointerdown against the grid background", async () => {
    tiles.reorder.mockResolvedValue(undefined);
    press("e");
    $("#grid").dispatchEvent(new Event("pointerdown", { bubbles: true }));
    await flush();

    expect(tiles.reorder).toHaveBeenCalledTimes(1);
    expect($("#grid").classList.contains("is-editing")).toBe(false);
  });

  it("supports deleting via keyboard confirmation and canceling with Escape or Cancel button", async () => {
    tiles.remove.mockResolvedValue(undefined);

    press("ArrowRight"); // bravo
    press("e");
    press("Backspace");
    expect(
      $('[data-tile-id="bravo"] .tile-delete-confirm').classList.contains(
        "is-confirming",
      ),
    ).toBe(true);

    press("Escape");
    expect(
      $('[data-tile-id="bravo"] .tile-delete-confirm').classList.contains(
        "is-confirming",
      ),
    ).toBe(false);
    expect($("#grid").classList.contains("is-editing")).toBe(true);

    $('[data-tile-id="charlie"] .tile-delete-badge').click();
    $('[data-tile-id="charlie"] .tile-delete-confirm-cancel').click();
    expect(
      $('[data-tile-id="charlie"] .tile-delete-confirm').classList.contains(
        "is-confirming",
      ),
    ).toBe(false);

    $('[data-tile-id="charlie"] .tile-delete-badge').click();
    $('[data-tile-id="charlie"] .tile-delete-confirm-remove').click();
    await flush();
    expect(tiles.remove).toHaveBeenCalledWith("charlie");
    expect(gridTileIds()).not.toContain("charlie");
  });

  it("enters edit mode after a 550ms pointer hold and cancels if released early", async () => {
    const bravo = $<HTMLButtonElement>('[data-tile-id="bravo"]');

    bravo.dispatchEvent(pointerEvent("pointerdown", { pointerId: 1 }));
    await new Promise((resolve) => setTimeout(resolve, 150));
    bravo.dispatchEvent(pointerEvent("pointerup", { pointerId: 1 }));
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect($("#grid").classList.contains("is-editing")).toBe(false);

    bravo.dispatchEvent(pointerEvent("pointerdown", { pointerId: 2 }));
    await vi.waitFor(
      () => expect($("#grid").classList.contains("is-editing")).toBe(true),
      { timeout: 2000 },
    );
    expect(bravo.classList.contains("is-grabbed")).toBe(true);
  });

  it("drags a tile in edit mode with a ghost clone and reorders on drop", async () => {
    const bravo = $<HTMLButtonElement>('[data-tile-id="bravo"]');
    const alpha = $<HTMLButtonElement>('[data-tile-id="alpha"]');
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: vi.fn(() => bravo),
    });

    press("e");
    alpha.dispatchEvent(
      pointerEvent("pointerdown", { pointerId: 7, clientX: 10, clientY: 10 }),
    );
    alpha.dispatchEvent(
      pointerEvent("pointermove", { pointerId: 7, clientX: 30, clientY: 10 }),
    );
    expect(document.querySelector(".tile-drag-ghost")).not.toBeNull();
    expect(alpha.classList.contains("is-dragging")).toBe(true);

    // Move onto the right half of bravo (rect x=100..200) to place alpha after bravo.
    window.dispatchEvent(
      pointerEvent("pointermove", { pointerId: 7, clientX: 180, clientY: 20 }),
    );
    await vi.waitFor(() =>
      expect(gridTileIds().slice(0, 3)).toEqual(["bravo", "alpha", "charlie"]),
    );

    // End drag cleans up the ghost and dragging classes.
    window.dispatchEvent(pointerEvent("pointerup", { pointerId: 7 }));
    expect(document.querySelector(".tile-drag-ghost")).toBeNull();
    expect(alpha.classList.contains("is-dragging")).toBe(false);
    expect($("#grid").classList.contains("is-dragging-active")).toBe(false);
  });
});

describe("gamepad", () => {
  function holdButtons(...pressed: number[]): { polls: number } {
    const seen = { polls: 0 };
    const pad = {
      buttons: Array.from({ length: 16 }, (_, i) => ({
        pressed: pressed.includes(i),
      })),
      axes: [0, 0],
    };
    Object.defineProperty(navigator, "getGamepads", {
      configurable: true,
      value: () => {
        seen.polls++;
        return [null, pad];
      },
    });
    return seen;
  }

  async function polled(seen: { polls: number }): Promise<void> {
    await vi.waitFor(() => expect(seen.polls).toBeGreaterThan(0), {
      timeout: 3000,
    });
  }

  async function tap(button: number): Promise<void> {
    await polled(holdButtons(button));
    await polled(holdButtons());
  }

  afterEach(async () => {
    await polled(holdButtons());
  });

  it("moves focus with the D-pad and enters edit mode on confirm hold", async () => {
    await tap(15); // D-pad right
    expect(focusedTileId()).toBe("bravo");

    holdButtons(0);
    await vi.waitFor(
      () => expect($("#grid").classList.contains("is-editing")).toBe(true),
      { timeout: 3000 },
    );
    expect($('[data-tile-id="bravo"]').classList.contains("is-grabbed")).toBe(
      true,
    );
    await polled(holdButtons());
    await new Promise((resolve) => setTimeout(resolve, 250));
    await tap(14); // D-pad left moves grabbed bravo before alpha
    expect(gridTileIds().slice(0, 2)).toEqual(["bravo", "alpha"]);
  });
});
