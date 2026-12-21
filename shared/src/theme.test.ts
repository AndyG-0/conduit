import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveTheme } from "./theme.js";

function mockMatchMedia(matches: boolean): void {
  const matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  // This suite runs under vitest's default `node` environment (no `window`
  // global at all, unlike a browser/jsdom), so `window` itself needs
  // stubbing, not just `matchMedia` on it.
  vi.stubGlobal("window", { matchMedia });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("resolveTheme", () => {
  it("resolves 'light' to light regardless of OS preference", () => {
    mockMatchMedia(true);
    expect(resolveTheme("light")).toBe("light");
  });

  it("resolves 'dark' to dark regardless of OS preference", () => {
    mockMatchMedia(false);
    expect(resolveTheme("dark")).toBe("dark");
  });

  it("resolves 'system' to dark when the OS prefers dark", () => {
    mockMatchMedia(true);
    expect(resolveTheme("system")).toBe("dark");
  });

  it("resolves 'system' to light when the OS does not prefer dark", () => {
    mockMatchMedia(false);
    expect(resolveTheme("system")).toBe("light");
  });
});

/** Stubs `document.documentElement.dataset` and `localStorage` (neither
 * exists in the `node` environment) and returns them for assertions. */
function stubDom(storage: Map<string, string> | "throws" = new Map()) {
  const dataset: Record<string, string> = {};
  vi.stubGlobal("document", { documentElement: { dataset } });
  vi.stubGlobal(
    "localStorage",
    storage === "throws"
      ? {
          getItem: () => {
            throw new Error("unavailable");
          },
          setItem: () => {
            throw new Error("quota");
          },
        }
      : {
          getItem: (key: string) => storage.get(key) ?? null,
          setItem: (key: string, value: string) => storage.set(key, value),
        },
  );
  return { dataset, storage };
}

/** A fresh copy of the module, since `applyTheme` keeps the active media
 * query listener in module state. */
async function loadTheme() {
  vi.resetModules();
  return import("./theme.js");
}

describe("applyCachedTheme", () => {
  it("paints the cached theme", async () => {
    const { applyCachedTheme } = await loadTheme();
    const { dataset } = stubDom(new Map([["conduit-theme-resolved", "light"]]));
    applyCachedTheme();
    expect(dataset.theme).toBe("light");
  });

  it("falls back to dark when nothing valid is cached", async () => {
    const { applyCachedTheme } = await loadTheme();
    const { dataset } = stubDom(new Map([["conduit-theme-resolved", "blue"]]));
    applyCachedTheme();
    expect(dataset.theme).toBe("dark");
  });

  it("falls back to dark when localStorage throws", async () => {
    const { applyCachedTheme } = await loadTheme();
    const { dataset } = stubDom("throws");
    applyCachedTheme();
    expect(dataset.theme).toBe("dark");
  });
});

describe("applyTheme", () => {
  it("paints and caches an explicit setting without watching the OS", async () => {
    const { applyTheme } = await loadTheme();
    const storage = new Map<string, string>();
    const { dataset } = stubDom(storage);
    const matchMedia = vi.fn();
    vi.stubGlobal("window", { matchMedia });

    applyTheme("light");

    expect(dataset.theme).toBe("light");
    expect(storage.get("conduit-theme-resolved")).toBe("light");
    expect(matchMedia).not.toHaveBeenCalled();
  });

  it("still paints when localStorage throws", async () => {
    const { applyTheme } = await loadTheme();
    const { dataset } = stubDom("throws");
    applyTheme("dark");
    expect(dataset.theme).toBe("dark");
  });

  it("follows OS changes for 'system' until another setting is chosen", async () => {
    const { applyTheme } = await loadTheme();
    const { dataset } = stubDom();
    let prefersDark = false;
    let listener: (() => void) | null = null;
    const mql = {
      get matches() {
        return prefersDark;
      },
      addEventListener: vi.fn((_: string, fn: () => void) => {
        listener = fn;
      }),
      removeEventListener: vi.fn(),
    };
    vi.stubGlobal("window", { matchMedia: () => mql });

    applyTheme("system");
    expect(dataset.theme).toBe("light");
    expect(mql.addEventListener).toHaveBeenCalledWith("change", listener);

    prefersDark = true;
    listener!();
    expect(dataset.theme).toBe("dark");

    applyTheme("light");
    expect(mql.removeEventListener).toHaveBeenCalledWith("change", listener);
    expect(dataset.theme).toBe("light");
  });
});
