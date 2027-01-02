import type { LookupAddress } from "node:dns";
import dns from "node:dns/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { safeFetch, SsrfBlockedError } from "../../src/lib/http-fetch.js";

function streamResponse(
  chunks: Uint8Array[],
  init: { status?: number; url?: string; contentType?: string } = {},
): Response {
  let index = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (index < chunks.length) {
        controller.enqueue(chunks[index++]);
      } else {
        controller.close();
      }
    },
  });
  const headers = new Headers();
  if (init.contentType !== undefined) {
    headers.set("content-type", init.contentType);
  }
  const response = new Response(body, { status: init.status ?? 200, headers });
  if (init.url !== undefined) {
    Object.defineProperty(response, "url", { value: init.url });
  }
  return response;
}

describe("safeFetch", () => {
  const fetchMock = vi.fn<typeof fetch>();
  let lookupMock: ReturnType<typeof vi.fn<() => Promise<LookupAddress[]>>>;

  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    lookupMock = vi
      .fn<() => Promise<LookupAddress[]>>()
      .mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
    vi.spyOn(dns, "lookup").mockImplementation(
      lookupMock as unknown as typeof dns.lookup,
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each(["file:///etc/passwd", "ftp://example.com/file"])(
    "blocks disallowed scheme %s before DNS lookup or fetch",
    async (url) => {
      await expect(safeFetch(url)).rejects.toThrow(SsrfBlockedError);
      expect(dns.lookup).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it("blocks when DNS resolution throws", async () => {
    lookupMock.mockRejectedValueOnce(new Error("ENOTFOUND"));

    await expect(safeFetch("https://missing.example/")).rejects.toThrow(
      new SsrfBlockedError("could not resolve host: missing.example"),
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("blocks when DNS resolution returns no addresses", async () => {
    lookupMock.mockResolvedValueOnce([]);

    await expect(safeFetch("https://empty.example/")).rejects.toThrow(
      new SsrfBlockedError("could not resolve host: empty.example"),
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("blocks if any resolved address fails the SSRF guard", async () => {
    lookupMock.mockResolvedValueOnce([
      { address: "93.184.216.34", family: 4 },
      { address: "127.0.0.1", family: 4 },
    ]);

    await expect(safeFetch("https://roundrobin.example/")).rejects.toThrow(
      /blocked target roundrobin\.example \(127\.0\.0\.1\)/,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("strips brackets from IPv6 hostnames before resolving", async () => {
    lookupMock.mockResolvedValueOnce([{ address: "::1", family: 6 }]);

    await expect(safeFetch("http://[::1]/")).rejects.toThrow(SsrfBlockedError);
    expect(dns.lookup).toHaveBeenCalledWith("::1", { all: true });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("allows RFC1918 homelab targets, forwards headers, and concatenates chunks", async () => {
    lookupMock.mockResolvedValueOnce([{ address: "192.168.1.50", family: 4 }]);
    fetchMock.mockResolvedValueOnce(
      streamResponse(
        [new TextEncoder().encode("hello "), new TextEncoder().encode("world")],
        {
          status: 201,
          url: "http://jellyfin.local/items",
          contentType: "text/plain",
        },
      ),
    );

    const result = await safeFetch("http://jellyfin.local/items", {
      headers: { Authorization: "Bearer token" },
    });

    expect(fetchMock).toHaveBeenCalledWith(
      new URL("http://jellyfin.local/items"),
      expect.objectContaining({
        redirect: "follow",
        headers: { Authorization: "Bearer token" },
        signal: expect.any(AbortSignal),
      }),
    );
    expect(result).toEqual({
      status: 201,
      contentType: "text/plain",
      body: Buffer.from("hello world"),
      finalUrl: "http://jellyfin.local/items",
    });
    expect(dns.lookup).toHaveBeenCalledTimes(1);
  });

  it("returns empty body and contentType when response has neither", async () => {
    const response = new Response(null, { status: 204 });
    fetchMock.mockResolvedValueOnce(response);

    const result = await safeFetch("https://example.com/no-content");

    expect(result).toEqual({
      status: 204,
      contentType: "",
      body: Buffer.alloc(0),
      finalUrl: "https://example.com/no-content",
    });
  });

  it("re-validates a cross-host redirect and rejects blocked targets", async () => {
    lookupMock
      .mockResolvedValueOnce([{ address: "93.184.216.34", family: 4 }])
      .mockResolvedValueOnce([{ address: "169.254.169.254", family: 4 }]);
    fetchMock.mockResolvedValueOnce(
      streamResponse([new TextEncoder().encode("secret")], {
        url: "http://metadata.internal/latest/meta-data",
      }),
    );

    await expect(safeFetch("https://example.com/redirect")).rejects.toThrow(
      /blocked target metadata\.internal \(169\.254\.169\.254\)/,
    );
    expect(dns.lookup).toHaveBeenCalledTimes(2);
    expect(dns.lookup).toHaveBeenLastCalledWith("metadata.internal", {
      all: true,
    });
  });

  it("returns the new finalUrl when a cross-host redirect resolves to an allowed IP", async () => {
    lookupMock
      .mockResolvedValueOnce([{ address: "93.184.216.34", family: 4 }])
      .mockResolvedValueOnce([{ address: "93.184.216.35", family: 4 }]);
    fetchMock.mockResolvedValueOnce(
      streamResponse([new TextEncoder().encode("ok")], {
        url: "https://cdn.example.net/icon.png",
        contentType: "image/png",
      }),
    );

    const result = await safeFetch("https://example.com/favicon.ico");

    expect(result.finalUrl).toBe("https://cdn.example.net/icon.png");
    expect(result.body).toEqual(Buffer.from("ok"));
    expect(dns.lookup).toHaveBeenCalledTimes(2);
  });

  it("cancels the reader and throws when the response exceeds 5 MiB", async () => {
    const cancel = vi.fn().mockResolvedValue(undefined);
    let readCount = 0;
    const chunk = new Uint8Array(3 * 1024 * 1024);
    const reader = {
      read: vi.fn(async () => {
        readCount++;
        return readCount <= 2
          ? { done: false, value: chunk }
          : { done: true, value: undefined };
      }),
      cancel,
    };
    const response = {
      status: 200,
      url: "https://example.com/huge",
      headers: new Headers({ "content-type": "application/octet-stream" }),
      body: { getReader: () => reader },
    } as unknown as Response;
    fetchMock.mockResolvedValueOnce(response);

    await expect(safeFetch("https://example.com/huge")).rejects.toThrow(
      "response exceeded size limit",
    );
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("aborts the request when timeoutMs elapses", async () => {
    vi.useFakeTimers();
    try {
      fetchMock.mockImplementationOnce(
        (_input, init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => {
              reject(new DOMException("aborted", "AbortError"));
            });
          }),
      );

      const promise = safeFetch("https://slow.example/", { timeoutMs: 25 });
      const expectation = expect(promise).rejects.toThrow("aborted");
      await vi.advanceTimersByTimeAsync(25);
      await expectation;
    } finally {
      vi.useRealTimers();
    }
  });
});
