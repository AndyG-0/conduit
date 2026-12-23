import { emit } from "@tauri-apps/api/event";
import { clearMocks } from "@tauri-apps/api/mocks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { $, callsTo, installBackend, loadIndexHtml } from "./test/harness";
import type { FakeBackend } from "./test/harness";

const IDLE_MS = 3 * 60 * 1000;

// screensaver.ts caches the Aerial catalog (or its failure) for the whole
// session and adds window listeners in `initScreensaver`, so each test gets
// a fresh module and removes the listeners the previous one added.
let added: [string, EventListenerOrEventListenerObject][] = [];

async function start(overrides: Partial<FakeBackend> = {}): Promise<void> {
  installBackend({ fullscreen: true, ...overrides });
  vi.resetModules();
  const { initScreensaver } = await import("./screensaver");
  initScreensaver();
  await vi.advanceTimersByTimeAsync(0);
}

beforeEach(() => {
  vi.useFakeTimers();
  loadIndexHtml();
  Object.defineProperty(navigator, "getGamepads", {
    configurable: true,
    value: () => [],
  });
  HTMLMediaElement.prototype.play = () => Promise.resolve();
  HTMLMediaElement.prototype.pause = () => {};
  HTMLMediaElement.prototype.load = () => {};
  const original = window.addEventListener.bind(window);
  vi.spyOn(window, "addEventListener").mockImplementation(
    (type: string, listener: EventListenerOrEventListenerObject | null) => {
      if (listener) {
        added.push([type, listener]);
        original(type, listener);
      }
    },
  );
});

afterEach(() => {
  for (const [type, listener] of added) {
    window.removeEventListener(type, listener);
  }
  added = [];
  vi.restoreAllMocks();
  vi.useRealTimers();
  clearMocks();
});

const overlay = () => $("#screensaver");
const video = () => $<HTMLVideoElement>("#screensaver-video");

describe("screensaver", () => {
  it("shows an Aerial video after 3 idle minutes in fullscreen", async () => {
    await start();
    await vi.advanceTimersByTimeAsync(IDLE_MS - 1000);
    expect(overlay().hidden).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);

    expect(overlay().hidden).toBe(false);
    expect(video().getAttribute("src")).toBe(
      "https://aerial.example.com/coast.mov",
    );
    expect(callsTo("enter_screensaver")).toHaveLength(1);
  });

  it("activity pushes the idle deadline back", async () => {
    await start();
    await vi.advanceTimersByTimeAsync(IDLE_MS - 1000);
    window.dispatchEvent(new Event("mousemove"));
    await vi.advanceTimersByTimeAsync(IDLE_MS - 1000);
    expect(overlay().hidden).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(overlay().hidden).toBe(false);
  });

  it("any key dismisses it and re-arms the timer", async () => {
    await start();
    await vi.advanceTimersByTimeAsync(IDLE_MS);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
    await vi.advanceTimersByTimeAsync(0);

    expect(overlay().hidden).toBe(true);
    expect(video().hasAttribute("src")).toBe(false);
    expect(callsTo("exit_screensaver")).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(IDLE_MS);
    expect(overlay().hidden).toBe(false);
    // The catalog is fetched once per session, not per show.
    expect(callsTo("fetch_aerial_catalog")).toHaveLength(1);
  });

  it("activity relayed from a tile's webview dismisses it", async () => {
    await start();
    await vi.advanceTimersByTimeAsync(IDLE_MS);
    expect(overlay().hidden).toBe(false);
    await emit("tile-activity");
    await vi.advanceTimersByTimeAsync(0);
    expect(overlay().hidden).toBe(true);
  });

  it("gamepad input dismisses it", async () => {
    await start();
    await vi.advanceTimersByTimeAsync(IDLE_MS);
    Object.defineProperty(navigator, "getGamepads", {
      configurable: true,
      value: () => [{ buttons: [{ pressed: true }], axes: [0, 0] }],
    });
    await vi.advanceTimersByTimeAsync(500);
    expect(overlay().hidden).toBe(true);
  });

  it("stays off when disabled in Settings", async () => {
    await start({
      preferences: {
        screensaver_enabled: false,
        theme: "dark",
        tmdb_api_key_set: false,
      },
    });
    await vi.advanceTimersByTimeAsync(IDLE_MS * 2);
    expect(overlay().hidden).toBe(true);
    expect(callsTo("fetch_aerial_catalog")).toHaveLength(0);
  });

  it("stays off when not fullscreen, but re-checks later", async () => {
    await start({ fullscreen: false });
    await vi.advanceTimersByTimeAsync(IDLE_MS);
    expect(overlay().hidden).toBe(true);
    installBackend({ fullscreen: true });
    await vi.advanceTimersByTimeAsync(IDLE_MS);
    expect(overlay().hidden).toBe(false);
  });

  it("gives up for the session if the catalog can't be fetched", async () => {
    await start({ failures: { fetch_aerial_catalog: "offline" } });
    await vi.advanceTimersByTimeAsync(IDLE_MS);
    expect(overlay().hidden).toBe(true);
    window.dispatchEvent(new Event("mousemove"));
    await vi.advanceTimersByTimeAsync(IDLE_MS * 3);
    expect(callsTo("fetch_aerial_catalog")).toHaveLength(1);
    expect(callsTo("enter_screensaver")).toHaveLength(0);
  });
});
