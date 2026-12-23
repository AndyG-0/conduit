/**
 * Test harness for the Tauri frontend: loads index.html's real markup into
 * jsdom, answers `invoke(...)` calls from an in-memory fake of the Rust
 * commands (via `@tauri-apps/api/mocks`' `mockIPC`), and boots `main.ts`.
 *
 * The app modules query the DOM and register `window` listeners at module
 * scope, so each test file boots the app once (`bootApp` in `beforeAll`) and
 * resets the fake backend's state per test instead of re-importing — a
 * second import would leave the first copy's `keydown` listeners attached
 * and double-handle every key press. Vitest gives each test file its own
 * jsdom window, so files never share that state.
 */
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { vi } from "vitest";
import indexHtml from "../../index.html?raw";
import type {
  AerialVideo,
  AppTile,
  AppTileInput,
  Preferences,
  TrendingBanner,
} from "../types";

export interface IpcCall {
  cmd: string;
  args: Record<string, unknown>;
}

export interface FakeBackend {
  tiles: AppTile[];
  preferences: Preferences;
  fullscreen: boolean;
  autostart: boolean;
  blockedDomains: Record<string, string[]>;
  trending: Record<string, TrendingBanner>;
  jellyfinBanners: Record<string, TrendingBanner>;
  aerial: AerialVideo[];
  /** Commands listed here reject with the given message. */
  failures: Record<string, string>;
  calls: IpcCall[];
}

export function tile(id: string, overrides: Partial<AppTile> = {}): AppTile {
  return {
    id,
    name: id[0].toUpperCase() + id.slice(1),
    base_url: `https://${id}.example.com`,
    allowed_domains: [],
    icon_slug: null,
    jellyfin_api_key_set: false,
    ...overrides,
  };
}

export function defaultBackend(): FakeBackend {
  return {
    tiles: [tile("alpha"), tile("bravo"), tile("charlie"), tile("delta")],
    preferences: {
      screensaver_enabled: true,
      theme: "dark",
      tmdb_api_key_set: false,
    },
    fullscreen: false,
    autostart: false,
    blockedDomains: {},
    trending: {},
    jellyfinBanners: {},
    aerial: [{ name: "Coast", url: "https://aerial.example.com/coast.mov" }],
    failures: {},
    calls: [],
  };
}

/** The backend the installed IPC mock currently answers from. */
export let backend: FakeBackend = defaultBackend();

function handle(cmd: string, args: Record<string, unknown>): unknown {
  backend.calls.push({ cmd, args });
  const failure = backend.failures[cmd];
  if (failure !== undefined) throw new Error(failure);

  switch (cmd) {
    case "list_apps":
      return structuredClone(backend.tiles);
    case "get_preferences":
      return { ...backend.preferences };
    case "is_fullscreen":
      return backend.fullscreen;
    case "toggle_fullscreen":
      backend.fullscreen = !backend.fullscreen;
      return backend.fullscreen;
    case "list_blocked_domains":
      return backend.blockedDomains[args.tileId as string] ?? [];
    case "dismiss_blocked_domain": {
      const id = args.tileId as string;
      backend.blockedDomains[id] = (backend.blockedDomains[id] ?? []).filter(
        (d) => d !== args.domain,
      );
      return null;
    }
    case "create_app": {
      const input = args.input as AppTileInput;
      const created: AppTile = {
        id: `new-${backend.tiles.length + 1}`,
        ...input,
        jellyfin_api_key_set: false,
      };
      backend.tiles.push(created);
      return created;
    }
    case "update_app": {
      const existing = backend.tiles.find((t) => t.id === args.id);
      if (!existing) throw new Error(`no tile ${String(args.id)}`);
      Object.assign(existing, args.input as AppTileInput);
      return { ...existing };
    }
    case "delete_app":
      backend.tiles = backend.tiles.filter((t) => t.id !== args.id);
      return null;
    case "reorder_apps": {
      const ids = args.ids as string[];
      backend.tiles = ids.map((id) => backend.tiles.find((t) => t.id === id)!);
      return null;
    }
    case "set_screensaver_enabled":
      backend.preferences.screensaver_enabled = args.enabled as boolean;
      return null;
    case "set_theme":
      backend.preferences.theme = args.theme as Preferences["theme"];
      return null;
    case "set_tmdb_api_key":
      backend.preferences.tmdb_api_key_set = args.apiKey !== null;
      return null;
    case "set_jellyfin_api_key": {
      const t = backend.tiles.find((x) => x.id === args.tileId);
      if (t) t.jellyfin_api_key_set = true;
      return null;
    }
    case "fetch_trending_catalog":
      return backend.trending;
    case "fetch_jellyfin_banner":
      return backend.jellyfinBanners[args.tileId as string] ?? null;
    case "fetch_aerial_catalog":
      return backend.aerial;
    case "plugin:autostart|is_enabled":
      return backend.autostart;
    case "plugin:autostart|enable":
      backend.autostart = true;
      return null;
    case "plugin:autostart|disable":
      backend.autostart = false;
      return null;
    case "launch_app":
    case "enter_screensaver":
    case "exit_screensaver":
    case "debug_log":
      return null;
    default:
      throw new Error(`unmocked command: ${cmd}`);
  }
}

/** Installs a fresh fake backend behind `invoke` (and mocked `listen`/`emit`).
 * Pair with `clearMocks()` in `afterEach`. */
export function installBackend(
  overrides: Partial<FakeBackend> = {},
): FakeBackend {
  backend = { ...defaultBackend(), ...overrides };
  mockIPC((cmd, args) => handle(cmd, (args ?? {}) as Record<string, unknown>), {
    shouldMockEvents: true,
  });
  return backend;
}

export function callsTo(cmd: string): Record<string, unknown>[] {
  return backend.calls.filter((c) => c.cmd === cmd).map((c) => c.args);
}

/** Lets pending `invoke` promises and their `.then` chains settle. */
export async function flush(): Promise<void> {
  for (let i = 0; i < 10; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

/** Browser APIs jsdom doesn't implement but the app calls on startup. */
function stubMissingBrowserApis(): void {
  vi.stubGlobal(
    "matchMedia",
    (query: string): MediaQueryList =>
      ({
        matches: false,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  );
  Object.defineProperty(navigator, "getGamepads", {
    configurable: true,
    value: () => [],
  });
  // jsdom has no media playback.
  HTMLMediaElement.prototype.play = () => Promise.resolve();
  HTMLMediaElement.prototype.pause = () => {};
  HTMLMediaElement.prototype.load = () => {};
}

export function loadIndexHtml(): void {
  const doc = new DOMParser().parseFromString(indexHtml, "text/html");
  document.body.innerHTML = doc.body.innerHTML;
}

/**
 * jsdom does no layout, so every rect is zero. Lays the grid's tiles out as
 * a `columns`-wide grid of 100x100 cells in DOM order, re-read on every call
 * so a reorder (which re-appends tiles) moves them like real CSS grid would.
 */
export function layOutGrid(columns = 3): void {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      const tiles = Array.from(document.querySelectorAll("#grid .tile"));
      const index = tiles.indexOf(this);
      if (index === -1) return new DOMRect(0, 0, 0, 0);
      const x = (index % columns) * 100;
      const y = Math.floor(index / columns) * 100;
      return new DOMRect(x, y, 100, 100);
    },
  );
}

/**
 * Loads index.html, imports `main.ts` (which pulls in every view), and runs
 * its `DOMContentLoaded` startup against a fake backend. Call once per test
 * file, in `beforeAll`.
 *
 * By default the startup mock is cleared afterwards, so each test installs
 * its own with `installBackend`. Pass `keepMocks` to keep it instead: the
 * `listen(...)` handlers `main.ts` registers at startup only live in that
 * mock, so a test that `emit`s an app event needs it (then `clearMocks()` in
 * `afterAll`, and reset `backend` fields per test instead of reinstalling).
 */
export async function bootApp(
  overrides: Partial<FakeBackend> = {},
  { keepMocks = false } = {},
): Promise<typeof import("../main")> {
  stubMissingBrowserApis();
  loadIndexHtml();
  installBackend(overrides);
  const main = await import("../main");
  window.dispatchEvent(new Event("DOMContentLoaded"));
  await flush();
  if (!keepMocks) clearMocks();
  return main;
}

export function press(key: string, init: KeyboardEventInit = {}): void {
  window.dispatchEvent(
    new KeyboardEvent("keydown", { key, bubbles: true, ...init }),
  );
}

export function gridTileIds(): string[] {
  return Array.from(document.querySelectorAll<HTMLElement>("#grid .tile")).map(
    (el) => el.dataset.tileId!,
  );
}

export function focusedTileId(): string | undefined {
  return (document.activeElement as HTMLElement | null)?.dataset.tileId;
}

export function $<T extends Element = HTMLElement>(selector: string): T {
  const el = document.querySelector<T>(selector);
  if (!el) throw new Error(`no element matches ${selector}`);
  return el;
}
