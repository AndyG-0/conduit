import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  UNAUTHENTICATED_EVENT,
  authApi,
  faviconProxyUrl,
  preferencesApi,
  proxyApi,
  tilesApi,
} from "./api-client";

const fetchMock = vi.fn<typeof fetch>();

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function lastCall(): { path: string; init: RequestInit } {
  const [path, init] = fetchMock.mock.lastCall!;
  return { path: String(path), init: init! };
}

let unauthenticated: ReturnType<typeof vi.fn<(e: Event) => void>>;

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  unauthenticated = vi.fn();
  window.addEventListener(UNAUTHENTICATED_EVENT, unauthenticated);
});

afterEach(() => {
  window.removeEventListener(UNAUTHENTICATED_EVENT, unauthenticated);
  fetchMock.mockReset();
  vi.unstubAllGlobals();
});

describe("request building", () => {
  it("sends a GET with credentials and no body or content type", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, []));

    await expect(tilesApi.list()).resolves.toEqual([]);

    const { path, init } = lastCall();
    expect(path).toBe("/api/tiles");
    expect(init).toEqual({
      method: "GET",
      credentials: "include",
      headers: undefined,
      body: undefined,
    });
  });

  it("JSON-encodes a body and sets the content type", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { id: "t1" }));
    const input = {
      name: "Plex",
      base_url: "https://plex.tv",
      icon_slug: null,
    };

    await tilesApi.create(input);

    const { path, init } = lastCall();
    expect(path).toBe("/api/tiles");
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({ "Content-Type": "application/json" });
    expect(JSON.parse(String(init.body))).toEqual(input);
  });

  it("URL-encodes tile ids in the path", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));

    await tilesApi.remove("a/b c");
    expect(lastCall().path).toBe("/api/tiles/a%2Fb%20c");
    expect(lastCall().init.method).toBe("DELETE");

    await tilesApi.setJellyfinKey("x/y", "k");
    expect(lastCall().path).toBe("/api/tiles/x%2Fy/jellyfin-key");
    expect(lastCall().init.method).toBe("PUT");
    expect(JSON.parse(String(lastCall().init.body))).toEqual({ apiKey: "k" });

    fetchMock.mockResolvedValue(jsonResponse(200, null));
    await proxyApi.jellyfinBanner("j/1");
    expect(lastCall().path).toBe("/api/proxy/jellyfin/j%2F1");
  });

  it("maps each preferences call to its endpoint", async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(jsonResponse(200, { theme: "dark" })),
    );

    await preferencesApi.setTheme("light");
    expect(lastCall().path).toBe("/api/preferences/theme");
    expect(JSON.parse(String(lastCall().init.body))).toEqual({
      theme: "light",
    });

    await preferencesApi.setScreensaverEnabled(false);
    expect(lastCall().path).toBe("/api/preferences/screensaver");
    expect(JSON.parse(String(lastCall().init.body))).toEqual({
      enabled: false,
    });

    await preferencesApi.setTmdbApiKey("secret-ish");
    expect(lastCall().path).toBe("/api/preferences/tmdb-key");
  });

  it("resolves a 204 to undefined without parsing a body", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));

    await expect(tilesApi.reorder(["a", "b"])).resolves.toBeUndefined();
    expect(JSON.parse(String(lastCall().init.body))).toEqual({
      ids: ["a", "b"],
    });
  });

  it("builds the favicon proxy URL with an encoded tile id", () => {
    expect(faviconProxyUrl("a&b")).toBe("/api/proxy/favicon?tileId=a%26b");
  });
});

describe("errors", () => {
  it("throws ApiError with the server's JSON error message", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(400, { error: "base_url must be http(s)" }),
    );

    const err = await tilesApi.list().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({
      status: 400,
      message: "base_url must be http(s)",
    });
  });

  it("falls back to statusText when the error body isn't JSON", async () => {
    fetchMock.mockResolvedValue(
      new Response("<html>oops</html>", {
        status: 502,
        statusText: "Bad Gateway",
      }),
    );

    await expect(tilesApi.list()).rejects.toMatchObject({
      status: 502,
      message: "Bad Gateway",
    });
  });

  it("falls back to statusText when the JSON has no string error", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ error: 42 }), {
        status: 500,
        statusText: "Internal Server Error",
      }),
    );

    await expect(tilesApi.list()).rejects.toMatchObject({
      status: 500,
      message: "Internal Server Error",
    });
  });

  it("does not fire the unauthenticated event for non-401 errors", async () => {
    fetchMock.mockResolvedValue(jsonResponse(403, { error: "nope" }));

    await expect(tilesApi.list()).rejects.toBeInstanceOf(ApiError);
    expect(unauthenticated).not.toHaveBeenCalled();
  });
});

describe("401 handling", () => {
  it("fires the unauthenticated event and surfaces the server error", async () => {
    fetchMock.mockResolvedValue(jsonResponse(401, { error: "expired" }));

    await expect(tilesApi.list()).rejects.toMatchObject({
      status: 401,
      message: "expired",
    });
    expect(unauthenticated).toHaveBeenCalledTimes(1);
  });

  it("falls back to unauthenticated when a 401 has no JSON string error", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(401, {}));
    await expect(tilesApi.list()).rejects.toMatchObject({
      status: 401,
      message: "unauthenticated",
    });

    fetchMock.mockResolvedValueOnce(
      new Response("<html>denied</html>", {
        status: 401,
        statusText: "Unauthorized",
      }),
    );
    await expect(tilesApi.list()).rejects.toMatchObject({
      status: 401,
      message: "unauthenticated",
    });
    expect(unauthenticated).toHaveBeenCalledTimes(2);
  });

  it("fires it for setup and logout too", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse(401, {})));

    await expect(authApi.setup("passphrase")).rejects.toBeInstanceOf(ApiError);
    await expect(authApi.logout()).rejects.toBeInstanceOf(ApiError);
    expect(unauthenticated).toHaveBeenCalledTimes(2);
  });

  it("does not fire it for the login call's own 401 and keeps the error message", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(401, { error: "incorrect passphrase" }),
    );

    await expect(authApi.login("wrong-pass")).rejects.toMatchObject({
      status: 401,
      message: "incorrect passphrase",
    });
    expect(unauthenticated).not.toHaveBeenCalled();
    expect(lastCall().path).toBe("/api/auth/login");
    expect(JSON.parse(String(lastCall().init.body))).toEqual({
      passphrase: "wrong-pass",
    });
  });
});
