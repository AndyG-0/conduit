import { safeFetch } from "./http-fetch.js";

/**
 * Finds the best `<link rel="...icon...">` href in an HTML document. Prefers
 * a plain `icon`/`shortcut icon` over `apple-touch-icon` (usually a large
 * app-icon PNG, fine as a last resort but not the first choice for a small
 * tile badge) — many self-hosted apps (e.g. Jellyfin) only declare their
 * favicon this way, at a hashed/cache-busted filename that isn't at a
 * predictable path like `/favicon.ico`.
 *
 * Ported from `find_icon_href` in `src-tauri/src/favicon.rs`.
 */
export function findIconHref(html: string): string | null {
  const linkRe = /<link\s+[^>]*>/gis;
  const relDq = /\brel\s*=\s*"([^"]*)"/is;
  const relSq = /\brel\s*=\s*'([^']*)'/is;
  const hrefDq = /\bhref\s*=\s*"([^"]*)"/is;
  const hrefSq = /\bhref\s*=\s*'([^']*)'/is;

  const attr = (tag: string, dq: RegExp, sq: RegExp): string | null =>
    (dq.exec(tag) ?? sq.exec(tag))?.[1] ?? null;

  let appleTouchFallback: string | null = null;
  for (const match of html.matchAll(linkRe)) {
    const tag = match[0];
    const rel = attr(tag, relDq, relSq)?.toLowerCase();
    if (!rel || !rel.includes("icon")) continue;
    const href = attr(tag, hrefDq, hrefSq);
    if (!href) continue;
    if (rel.includes("apple-touch-icon")) {
      appleTouchFallback ??= href;
      continue;
    }
    return href;
  }
  return appleTouchFallback;
}

export interface FaviconResult {
  contentType: string;
  body: Buffer;
}

/**
 * Raster image types the proxy is willing to serve. The body comes from a
 * tile's site, which Conduit doesn't control, and `/api/proxy/favicon` serves
 * it from Conduit's own origin — so a type like `text/html` or
 * `image/svg+xml` (which can carry script) would let that site run active
 * content with the user's session. Anything not on this list is treated as
 * "no favicon".
 */
const ALLOWED_FAVICON_TYPES: ReadonlySet<string> = new Set([
  "image/png",
  "image/x-icon",
  "image/vnd.microsoft.icon",
  "image/gif",
  "image/jpeg",
  "image/webp",
]);

/**
 * Normalizes a declared content-type (dropping parameters such as
 * `; charset=...`) and returns it if it's an allowed raster image type, or
 * `null` otherwise. An empty type defaults to `image/x-icon`, as before:
 * many devices serve `/favicon.ico` with no content-type at all, and the
 * route sends `nosniff`, so the browser can only treat it as an image.
 */
export function allowedFaviconType(declared: string): string | null {
  const type = (declared.split(";")[0] ?? "").trim().toLowerCase();
  if (type === "") return "image/x-icon";
  return ALLOWED_FAVICON_TYPES.has(type) ? type : null;
}

/**
 * Best-effort favicon fetch for tile icons, run server-side rather than
 * through the browser's own `<img>` loading pipeline — same rationale as
 * `fetch_favicon` in `src-tauri/src/favicon.rs`: `web/src/icons.ts` tries a
 * direct in-page `<img src>` first and only calls this (via
 * `/api/proxy/favicon`) if that fails, which happens for a plain-HTTP local
 * network device (e.g. a homelab dashboard) — the PWA's own origin is HTTPS,
 * so that image load is mixed content and gets silently blocked by the
 * browser.
 *
 * `/favicon.ico` at the site root is tried first; on failure, falls back to
 * fetching the page itself and parsing its `<link rel="icon">` tags,
 * resolving a relative href against the page's *final* URL (post-redirect).
 * Returns `null` on any failure — callers should treat that as "no favicon
 * available", not surface an error.
 */
export async function fetchFavicon(
  baseUrl: string,
): Promise<FaviconResult | null> {
  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch {
    return null;
  }

  try {
    const direct = new URL("/favicon.ico", base);
    const result = await safeFetch(direct.toString());
    const contentType = allowedFaviconType(result.contentType);
    // A disallowed type (e.g. an SPA answering every path with its
    // index.html) falls through to the page scrape below.
    if (
      result.status >= 200 &&
      result.status < 300 &&
      result.body.length > 0 &&
      contentType
    ) {
      return { contentType, body: result.body };
    }
  } catch {
    // Fall through to the HTML-scraping path below.
  }

  try {
    const page = await safeFetch(base.toString());
    if (page.status < 200 || page.status >= 300) return null;
    const html = page.body.toString("utf8");
    const href = findIconHref(html);
    if (!href) return null;

    if (href.startsWith("data:")) {
      const match = /^data:([^;,]*)(;base64)?,(.*)$/s.exec(href);
      if (!match) return null;
      const [, mime, isBase64, data] = match;
      const contentType = allowedFaviconType(mime ?? "");
      if (!contentType) return null;
      const body = isBase64
        ? Buffer.from(data ?? "", "base64")
        : Buffer.from(decodeURIComponent(data ?? ""), "utf8");
      return { contentType, body };
    }

    const iconUrl = new URL(href, page.finalUrl);
    const iconResult = await safeFetch(iconUrl.toString());
    if (iconResult.status < 200 || iconResult.status >= 300) return null;
    const contentType = allowedFaviconType(iconResult.contentType);
    if (!contentType) return null;
    return { contentType, body: iconResult.body };
  } catch {
    return null;
  }
}
