import { describe, expect, it, vi, beforeEach } from "vitest";
import { allowedFaviconType, findIconHref } from "../../src/lib/favicon.js";

describe("allowedFaviconType", () => {
  it.each([
    ["image/png", "image/png"],
    ["IMAGE/X-ICON", "image/x-icon"],
    ["image/vnd.microsoft.icon", "image/vnd.microsoft.icon"],
    ["image/jpeg; charset=binary", "image/jpeg"],
    ["image/gif", "image/gif"],
    ["image/webp", "image/webp"],
    ["", "image/x-icon"],
  ])("allows %j as %j", (declared, expected) => {
    expect(allowedFaviconType(declared)).toBe(expected);
  });

  it.each([
    "text/html",
    "image/svg+xml",
    "application/xhtml+xml",
    "text/xml",
    "application/octet-stream",
    "text/plain",
  ])("rejects %j", (declared) => {
    expect(allowedFaviconType(declared)).toBeNull();
  });
});

describe("findIconHref", () => {
  it("finds a plain rel=icon link", () => {
    const html = `<html><head><link rel="icon" href="/favicon.png"></head></html>`;
    expect(findIconHref(html)).toBe("/favicon.png");
  });

  it("finds a rel='shortcut icon' link with single quotes", () => {
    const html = `<link rel='shortcut icon' href='/assets/icon.png'>`;
    expect(findIconHref(html)).toBe("/assets/icon.png");
  });

  it("prefers a plain icon over an apple-touch-icon appearing first", () => {
    const html = `
      <link rel="apple-touch-icon" href="/apple-touch.png">
      <link rel="icon" href="/favicon.png">
    `;
    expect(findIconHref(html)).toBe("/favicon.png");
  });

  it("falls back to apple-touch-icon if no plain icon link exists", () => {
    const html = `<link rel="apple-touch-icon" href="/apple-touch.png">`;
    expect(findIconHref(html)).toBe("/apple-touch.png");
  });

  it("returns null when there is no icon link at all", () => {
    expect(findIconHref("<html><head></head></html>")).toBeNull();
  });

  it("ignores unrelated rel values", () => {
    const html = `<link rel="stylesheet" href="/style.css">`;
    expect(findIconHref(html)).toBeNull();
  });
});

vi.mock("../../src/lib/http-fetch.js", () => ({
  safeFetch: vi.fn(),
}));

describe("fetchFavicon", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it("returns the direct /favicon.ico when it fetches successfully", async () => {
    const { safeFetch } = await import("../../src/lib/http-fetch.js");
    vi.mocked(safeFetch).mockResolvedValueOnce({
      status: 200,
      contentType: "image/x-icon",
      body: Buffer.from("icon-bytes"),
      finalUrl: "https://example.com/favicon.ico",
    });

    const { fetchFavicon } = await import("../../src/lib/favicon.js");
    const result = await fetchFavicon("https://example.com/");
    expect(result).toEqual({
      contentType: "image/x-icon",
      body: Buffer.from("icon-bytes"),
    });
  });

  it("falls back to scraping the page's <link rel=icon> tag", async () => {
    const { safeFetch } = await import("../../src/lib/http-fetch.js");
    vi.mocked(safeFetch)
      .mockRejectedValueOnce(new Error("404"))
      .mockResolvedValueOnce({
        status: 200,
        contentType: "text/html",
        body: Buffer.from(`<link rel="icon" href="/icon.png">`),
        finalUrl: "https://example.com/",
      })
      .mockResolvedValueOnce({
        status: 200,
        contentType: "image/png",
        body: Buffer.from("scraped-icon-bytes"),
        finalUrl: "https://example.com/icon.png",
      });

    const { fetchFavicon } = await import("../../src/lib/favicon.js");
    const result = await fetchFavicon("https://example.com/");
    expect(result).toEqual({
      contentType: "image/png",
      body: Buffer.from("scraped-icon-bytes"),
    });
  });

  it("returns null when both the direct favicon and the page scrape fail", async () => {
    const { safeFetch } = await import("../../src/lib/http-fetch.js");
    vi.mocked(safeFetch)
      .mockRejectedValueOnce(new Error("404"))
      .mockResolvedValueOnce({
        status: 200,
        contentType: "text/html",
        body: Buffer.from(`<html><head></head></html>`),
        finalUrl: "https://example.com/",
      });

    const { fetchFavicon } = await import("../../src/lib/favicon.js");
    const result = await fetchFavicon("https://example.com/");
    expect(result).toBeNull();
  });

  it("falls back to the page scrape when /favicon.ico answers with HTML", async () => {
    const { safeFetch } = await import("../../src/lib/http-fetch.js");
    vi.mocked(safeFetch)
      .mockResolvedValueOnce({
        status: 200,
        contentType: "text/html; charset=utf-8",
        body: Buffer.from("<script>alert(1)</script>"),
        finalUrl: "https://example.com/favicon.ico",
      })
      .mockResolvedValueOnce({
        status: 200,
        contentType: "text/html",
        body: Buffer.from(`<link rel="icon" href="/icon.png">`),
        finalUrl: "https://example.com/",
      })
      .mockResolvedValueOnce({
        status: 200,
        contentType: "image/png",
        body: Buffer.from("scraped-icon-bytes"),
        finalUrl: "https://example.com/icon.png",
      });

    const { fetchFavicon } = await import("../../src/lib/favicon.js");
    const result = await fetchFavicon("https://example.com/");
    expect(result).toEqual({
      contentType: "image/png",
      body: Buffer.from("scraped-icon-bytes"),
    });
  });

  it("returns null when the scraped icon is SVG", async () => {
    const { safeFetch } = await import("../../src/lib/http-fetch.js");
    vi.mocked(safeFetch)
      .mockRejectedValueOnce(new Error("404"))
      .mockResolvedValueOnce({
        status: 200,
        contentType: "text/html",
        body: Buffer.from(`<link rel="icon" href="/icon.svg">`),
        finalUrl: "https://example.com/",
      })
      .mockResolvedValueOnce({
        status: 200,
        contentType: "image/svg+xml",
        body: Buffer.from("<svg><script>alert(1)</script></svg>"),
        finalUrl: "https://example.com/icon.svg",
      });

    const { fetchFavicon } = await import("../../src/lib/favicon.js");
    expect(await fetchFavicon("https://example.com/")).toBeNull();
  });

  it("returns null for a data: icon with a non-image type", async () => {
    const { safeFetch } = await import("../../src/lib/http-fetch.js");
    vi.mocked(safeFetch)
      .mockRejectedValueOnce(new Error("404"))
      .mockResolvedValueOnce({
        status: 200,
        contentType: "text/html",
        body: Buffer.from(
          `<link rel="icon" href="data:text/html,%3Cscript%3Ealert(1)%3C/script%3E">`,
        ),
        finalUrl: "https://example.com/",
      });

    const { fetchFavicon } = await import("../../src/lib/favicon.js");
    expect(await fetchFavicon("https://example.com/")).toBeNull();
  });

  it("accepts a base64 data: PNG icon", async () => {
    const { safeFetch } = await import("../../src/lib/http-fetch.js");
    vi.mocked(safeFetch)
      .mockRejectedValueOnce(new Error("404"))
      .mockResolvedValueOnce({
        status: 200,
        contentType: "text/html",
        body: Buffer.from(
          `<link rel="icon" href="data:image/png;base64,${Buffer.from("png-bytes").toString("base64")}">`,
        ),
        finalUrl: "https://example.com/",
      });

    const { fetchFavicon } = await import("../../src/lib/favicon.js");
    expect(await fetchFavicon("https://example.com/")).toEqual({
      contentType: "image/png",
      body: Buffer.from("png-bytes"),
    });
  });

  it("returns null for an invalid base URL", async () => {
    const { fetchFavicon } = await import("../../src/lib/favicon.js");
    const result = await fetchFavicon("not-a-url");
    expect(result).toBeNull();
  });
});
