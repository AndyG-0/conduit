import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Runs under vitest's `node` environment, so the browser globals the module
// touches (navigator.getGamepads, requestAnimationFrame, document) are
// stubbed. rAF callbacks are queued, not run, so each test steps frames by
// hand with `frame()` and controls the clock through `performance.now`.

interface FakePad {
  buttons: { pressed: boolean }[];
  axes: number[];
}

function makePad(): FakePad {
  return {
    buttons: Array.from({ length: 16 }, () => ({ pressed: false })),
    axes: [0, 0],
  };
}

let pads: (FakePad | null)[];
let queued: (() => void)[];
let now: number;
let click: ReturnType<typeof vi.fn>;

function frame(at: number): void {
  now = at;
  const callbacks = queued;
  queued = [];
  for (const cb of callbacks) cb();
}

/** A fresh copy of the module, since polling state lives at module scope. */
async function loadGamepad() {
  vi.resetModules();
  return import("./gamepad.js");
}

beforeEach(() => {
  pads = [];
  queued = [];
  now = 0;
  click = vi.fn();
  vi.stubGlobal("navigator", { getGamepads: () => pads });
  vi.stubGlobal("requestAnimationFrame", (cb: () => void) => {
    queued.push(cb);
    return queued.length;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {
    queued = [];
  });
  vi.stubGlobal("document", { activeElement: { click } });
  vi.spyOn(performance, "now").mockImplementation(() => now);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("startGamepadPolling", () => {
  it("moves focus for each D-pad direction", async () => {
    const { startGamepadPolling } = await loadGamepad();
    const pad = makePad();
    pads = [null, pad];
    const moveFocus = vi.fn();
    startGamepadPolling(moveFocus, () => true);

    const cases = [
      [12, "up"],
      [13, "down"],
      [14, "left"],
      [15, "right"],
    ] as const;
    let t = 1000;
    for (const [button, direction] of cases) {
      pad.buttons[button]!.pressed = true;
      frame(t);
      pad.buttons[button]!.pressed = false;
      expect(moveFocus).toHaveBeenLastCalledWith(direction);
      t += 1000;
    }
    expect(moveFocus).toHaveBeenCalledTimes(4);
  });

  it("maps the left stick past the deadzone to the dominant axis", async () => {
    const { startGamepadPolling } = await loadGamepad();
    const pad = makePad();
    pads = [pad];
    const moveFocus = vi.fn();
    startGamepadPolling(moveFocus, () => true);

    const cases = [
      [[0.9, 0.2], "right"],
      [[-0.9, 0.2], "left"],
      [[0.2, 0.9], "down"],
      [[0.2, -0.9], "up"],
    ] as const;
    let t = 1000;
    for (const [axes, direction] of cases) {
      pad.axes = [...axes];
      frame(t);
      expect(moveFocus).toHaveBeenLastCalledWith(direction);
      t += 1000;
    }

    pad.axes = [0.3, -0.3];
    frame(t);
    expect(moveFocus).toHaveBeenCalledTimes(4);
  });

  it("rate-limits repeated moves while a direction is held", async () => {
    const { startGamepadPolling } = await loadGamepad();
    const pad = makePad();
    pads = [pad];
    const moveFocus = vi.fn();
    startGamepadPolling(moveFocus, () => true);

    pad.buttons[15]!.pressed = true;
    frame(1000);
    frame(1100);
    expect(moveFocus).toHaveBeenCalledTimes(1);
    frame(1300);
    expect(moveFocus).toHaveBeenCalledTimes(2);
  });

  it("ignores input while the grid is not focused, but keeps polling", async () => {
    const { startGamepadPolling } = await loadGamepad();
    const pad = makePad();
    pads = [pad];
    const moveFocus = vi.fn();
    let gridFocused = false;
    startGamepadPolling(moveFocus, () => gridFocused);

    pad.buttons[12]!.pressed = true;
    frame(1000);
    expect(moveFocus).not.toHaveBeenCalled();
    expect(queued).toHaveLength(1);

    gridFocused = true;
    frame(2000);
    expect(moveFocus).toHaveBeenCalledWith("up");
  });

  it("clicks the focused element on a short confirm press, on release", async () => {
    const { startGamepadPolling } = await loadGamepad();
    const pad = makePad();
    pads = [pad];
    const onConfirmHeld = vi.fn();
    startGamepadPolling(vi.fn(), () => true, onConfirmHeld);

    pad.buttons[0]!.pressed = true;
    frame(1000);
    frame(1200);
    expect(click).not.toHaveBeenCalled();

    pad.buttons[0]!.pressed = false;
    frame(1300);
    expect(click).toHaveBeenCalledTimes(1);
    expect(onConfirmHeld).not.toHaveBeenCalled();
  });

  it("fires onConfirmHeld once on a long press and does not click", async () => {
    const { startGamepadPolling } = await loadGamepad();
    const pad = makePad();
    pads = [pad];
    const onConfirmHeld = vi.fn();
    startGamepadPolling(vi.fn(), () => true, onConfirmHeld);

    pad.buttons[0]!.pressed = true;
    frame(1000);
    frame(1600);
    frame(1700);
    expect(onConfirmHeld).toHaveBeenCalledTimes(1);

    pad.buttons[0]!.pressed = false;
    frame(1800);
    expect(click).not.toHaveBeenCalled();
  });

  it("does nothing when no gamepad is connected", async () => {
    const { startGamepadPolling } = await loadGamepad();
    pads = [null];
    const moveFocus = vi.fn();
    startGamepadPolling(moveFocus, () => true);
    frame(1000);
    expect(moveFocus).not.toHaveBeenCalled();
    expect(queued).toHaveLength(1);
  });

  it("starts only one poll loop and stops it on stopGamepadPolling", async () => {
    const { startGamepadPolling, stopGamepadPolling } = await loadGamepad();
    startGamepadPolling(vi.fn(), () => true);
    startGamepadPolling(vi.fn(), () => true);
    expect(queued).toHaveLength(1);

    stopGamepadPolling();
    expect(queued).toHaveLength(0);
    stopGamepadPolling();

    startGamepadPolling(vi.fn(), () => true);
    expect(queued).toHaveLength(1);
  });
});

describe("isGamepadActive", () => {
  it("is false with no gamepad connected", async () => {
    const { isGamepadActive } = await loadGamepad();
    pads = [null];
    expect(isGamepadActive()).toBe(false);
  });

  it("is false for an idle gamepad", async () => {
    const { isGamepadActive } = await loadGamepad();
    pads = [makePad()];
    expect(isGamepadActive()).toBe(false);
  });

  it("is true while any button is pressed", async () => {
    const { isGamepadActive } = await loadGamepad();
    const pad = makePad();
    pad.buttons[7]!.pressed = true;
    pads = [pad];
    expect(isGamepadActive()).toBe(true);
  });

  it("is true while the stick is past the deadzone", async () => {
    const { isGamepadActive } = await loadGamepad();
    const pad = makePad();
    pad.axes = [0, -0.8];
    pads = [pad];
    expect(isGamepadActive()).toBe(true);
  });
});
