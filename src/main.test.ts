import { clearMocks } from "@tauri-apps/api/mocks";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  $,
  bootApp,
  callsTo,
  flush,
  focusedTileId,
  gridTileIds,
  installBackend,
  layOutGrid,
  press,
  tile,
} from "./test/harness";

let main: Awaited<ReturnType<typeof bootApp>>;

beforeAll(async () => {
  main = await bootApp();
});

// The grid is laid out 3 wide, so the default four tiles plus the Settings
// and Help pseudo-tiles sit as:
//   alpha    bravo     charlie
//   delta    settings  help
beforeEach(async () => {
  installBackend();
  layOutGrid(3);
  await main.renderGrid();
});

afterEach(() => {
  clearMocks();
});

describe("renderGrid", () => {
  it("renders each tile in backend order, then Settings and Help, focusing the first", () => {
    expect(gridTileIds()).toEqual([
      "alpha",
      "bravo",
      "charlie",
      "delta",
      "__settings__",
      "__help__",
    ]);
    expect(focusedTileId()).toBe("alpha");
    expect($("#tile-banner .tile-banner-name").textContent).toBe("Alpha");
  });

  it("escapes tile names", async () => {
    installBackend({ tiles: [tile("x", { name: "<img src=x onerror=1>" })] });
    await main.renderGrid();
    const name = $("#grid .tile .tile-name");
    expect(name.textContent).toBe("<img src=x onerror=1>");
    expect(name.querySelector("img")).toBeNull();
  });

  it("launches a tile on click", () => {
    $<HTMLButtonElement>('[data-tile-id="bravo"]').click();
    expect(callsTo("launch_app")).toEqual([{ id: "bravo" }]);
  });
});

describe("keyboard navigation", () => {
  it("moves focus spatially with the arrow keys", () => {
    press("ArrowRight");
    expect(focusedTileId()).toBe("bravo");
    press("ArrowDown");
    expect(focusedTileId()).toBe("__settings__");
    press("ArrowLeft");
    expect(focusedTileId()).toBe("delta");
    press("ArrowUp");
    expect(focusedTileId()).toBe("alpha");
  });

  it("stays put at the edge of the grid", () => {
    press("ArrowLeft");
    press("ArrowUp");
    expect(focusedTileId()).toBe("alpha");
  });

  it("updates the hero banner to the focused tile", () => {
    press("ArrowRight");
    expect($("#tile-banner .tile-banner-name").textContent).toBe("Bravo");
    expect($("#tile-banner").classList.contains("is-visible")).toBe(true);
  });

  it("launches the focused tile on Enter", () => {
    press("ArrowRight");
    press("Enter");
    expect(callsTo("launch_app")).toEqual([{ id: "bravo" }]);
  });

  it("toggles fullscreen on the primary modifier + Enter", () => {
    // jsdom's user agent isn't Windows, so the primary modifier is Cmd.
    press("Enter", { metaKey: true });
    expect(callsTo("toggle_fullscreen")).toHaveLength(1);
    expect(callsTo("launch_app")).toHaveLength(0);
  });

  it("opens Help on ? and goes back to the grid on Escape", async () => {
    press("?");
    expect($("#help").hidden).toBe(false);
    expect($("#grid").hidden).toBe(true);
    press("Escape");
    await flush();
    expect($("#help").hidden).toBe(true);
    expect($("#grid").hidden).toBe(false);
    expect(focusedTileId()).toBe("alpha");
  });
});

describe("edit mode", () => {
  it("E grabs the focused tile and arrows move it; Escape saves the order", async () => {
    press("e");
    expect($("#grid").classList.contains("is-editing")).toBe(true);
    expect($('[data-tile-id="alpha"]').classList.contains("is-grabbed")).toBe(
      true,
    );
    // Arrows never launch or move focus away from the grabbed tile.
    press("ArrowRight");
    press("ArrowDown");
    expect(gridTileIds().slice(0, 4)).toEqual([
      "bravo",
      "delta",
      "charlie",
      "alpha",
    ]);
    expect(focusedTileId()).toBe("alpha");
    expect(callsTo("launch_app")).toHaveLength(0);

    press("Escape");
    await flush();
    expect(callsTo("reorder_apps")).toEqual([
      { ids: ["bravo", "delta", "charlie", "alpha"] },
    ]);
    // Re-rendered from the backend's (now reordered) truth.
    expect($("#grid").classList.contains("is-editing")).toBe(false);
    expect(gridTileIds().slice(0, 4)).toEqual([
      "bravo",
      "delta",
      "charlie",
      "alpha",
    ]);
  });

  it("never swaps a tile with the Settings/Help pseudo-tiles", async () => {
    // alpha    bravo     charlie
    // settings help
    installBackend({ tiles: [tile("alpha"), tile("bravo"), tile("charlie")] });
    await main.renderGrid();
    press("e");
    press("ArrowDown"); // only Settings is below alpha
    expect(gridTileIds()).toEqual([
      "alpha",
      "bravo",
      "charlie",
      "__settings__",
      "__help__",
    ]);
    expect(focusedTileId()).toBe("alpha");
  });

  it("Enter releases and re-grabs a tile instead of launching it", () => {
    press("e");
    press("Enter");
    expect($('[data-tile-id="alpha"]').classList.contains("is-grabbed")).toBe(
      false,
    );
    // Nothing grabbed: arrows do nothing at all.
    press("ArrowRight");
    expect(gridTileIds()[0]).toBe("alpha");
    expect(focusedTileId()).toBe("alpha");
    press("Enter");
    expect($('[data-tile-id="alpha"]').classList.contains("is-grabbed")).toBe(
      true,
    );
    expect(callsTo("launch_app")).toHaveLength(0);
  });

  it("clicking a tile while editing does not launch it", () => {
    press("e");
    $<HTMLButtonElement>('[data-tile-id="bravo"]').click();
    expect(callsTo("launch_app")).toHaveLength(0);
  });

  it("re-renders from the backend when saving the order fails", async () => {
    press("e");
    press("ArrowRight");
    installBackend({ failures: { reorder_apps: "disk full" } });
    press("Escape");
    await flush();
    expect(callsTo("reorder_apps")).toHaveLength(1);
    expect(gridTileIds()[0]).toBe("alpha");
    expect($("#grid").classList.contains("is-editing")).toBe(false);
  });

  it("pressing the grid background exits edit mode", async () => {
    press("e");
    $("#grid").dispatchEvent(new Event("pointerdown", { bubbles: true }));
    await flush();
    expect(callsTo("reorder_apps")).toHaveLength(1);
    expect($("#grid").classList.contains("is-editing")).toBe(false);
  });

  it("Delete asks for confirmation; Enter removes the tile", async () => {
    press("ArrowRight"); // bravo
    press("e");
    press("Delete");
    const confirm = $('[data-tile-id="bravo"] .tile-delete-confirm');
    expect(confirm.classList.contains("is-confirming")).toBe(true);
    press("Enter");
    await flush();
    expect(callsTo("delete_app")).toEqual([{ id: "bravo" }]);
    expect(gridTileIds()).not.toContain("bravo");
  });

  it("Escape cancels a delete confirmation without leaving edit mode", () => {
    press("e");
    press("Backspace");
    press("Escape");
    expect(
      $('[data-tile-id="alpha"] .tile-delete-confirm').classList.contains(
        "is-confirming",
      ),
    ).toBe(false);
    expect($("#grid").classList.contains("is-editing")).toBe(true);
    expect(callsTo("delete_app")).toHaveLength(0);
  });

  it("the delete badge's Remove button deletes that tile", async () => {
    press("e");
    $('[data-tile-id="charlie"] .tile-delete-badge').click();
    $('[data-tile-id="charlie"] .tile-delete-confirm-remove').click();
    await flush();
    expect(callsTo("delete_app")).toEqual([{ id: "charlie" }]);
    expect(gridTileIds()).not.toContain("charlie");
    expect(callsTo("launch_app")).toHaveLength(0);
  });
});

describe("gamepad", () => {
  /** Replaces the connected pad's state; returns how many times the app's
   * rAF poll loop has read it since. */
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

  /** Waits (on the real rAF loop) until the app has polled the pad at least
   * once — a poll acts on what it reads synchronously, so by then a press
   * has been handled. */
  async function polled(seen: { polls: number }): Promise<void> {
    await vi.waitFor(() => expect(seen.polls).toBeGreaterThan(0), {
      timeout: 3000,
    });
  }

  /** Press and release, each seen by at least one poll. Released well
   * inside the 220ms auto-repeat, so it moves exactly once. */
  async function tap(button: number): Promise<void> {
    await polled(holdButtons(button));
    await polled(holdButtons());
  }

  afterEach(async () => {
    await polled(holdButtons());
  });

  it("moves focus with the D-pad, through the same spatial nav as the arrows", async () => {
    await tap(15); // D-pad right
    expect(focusedTileId()).toBe("bravo");
    // Past the auto-repeat delay, so the next press isn't swallowed.
    await new Promise((resolve) => setTimeout(resolve, 250));
    await tap(13); // D-pad down
    expect(focusedTileId()).toBe("__settings__");
  });

  it("holding confirm enters edit mode and the D-pad then moves the tile", async () => {
    holdButtons(0);
    await vi.waitFor(
      () => expect($("#grid").classList.contains("is-editing")).toBe(true),
      { timeout: 3000 },
    );
    await polled(holdButtons());
    await new Promise((resolve) => setTimeout(resolve, 250));
    await tap(15);
    expect(gridTileIds().slice(0, 2)).toEqual(["bravo", "alpha"]);
    // Releasing a held confirm doesn't also click (launch) the tile.
    expect(callsTo("launch_app")).toHaveLength(0);
  });

  it("a short confirm press clicks the focused tile on release", async () => {
    await polled(holdButtons(0));
    expect(callsTo("launch_app")).toHaveLength(0);
    await polled(holdButtons());
    expect(callsTo("launch_app")).toEqual([{ id: "alpha" }]);
  });
});

describe("Settings tile", () => {
  it("opens Settings; Escape goes back to the grid", async () => {
    $<HTMLButtonElement>('[data-tile-id="__settings__"]').click();
    await flush();
    expect($("#settings").hidden).toBe(false);
    press("Escape");
    await flush();
    expect($("#settings").hidden).toBe(true);
    expect($("#grid").hidden).toBe(false);
    expect(focusedTileId()).toBe("alpha");
  });
});
