import { Router } from "express";
import type { Registry } from "../lib/registry.js";
import type { SecretsStore } from "../lib/secrets.js";
import { fetchFavicon } from "../lib/favicon.js";
import { fetchTrendingCatalog } from "../lib/tmdb.js";
import { fetchJellyfinBanner } from "../lib/jellyfin-banner.js";

const PROXY_CSP =
  "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox";

/**
 * Proxy endpoints that fetch third-party data server-side so the browser
 * never makes the request directly — either because the target is
 * mixed-content (plain-HTTP LAN devices behind an HTTPS PWA origin) or
 * because it needs a secret (TMDB/Jellyfin API keys) that must never reach
 * the client.
 */
export function createProxyRouter(
  registry: Registry,
  secrets: SecretsStore,
): Router {
  const router = Router();

  // Everything under /api/proxy relays third-party data from Conduit's own
  // origin. The app-wide CSP is off (see app.ts), so pin a locked-down,
  // sandboxed policy here: if a response is ever opened as a top-level page,
  // nothing in it can run script or reach the session.
  router.use((_req, res, next) => {
    res.setHeader("Content-Security-Policy", PROXY_CSP);
    next();
  });

  router.get("/favicon", async (req, res) => {
    const tileId = typeof req.query.tileId === "string" ? req.query.tileId : "";
    const tile = tileId ? registry.get(tileId) : undefined;
    if (!tile) {
      res.status(404).json({ error: "unknown tile" });
      return;
    }

    const favicon = await fetchFavicon(tile.base_url);
    if (!favicon) {
      res.status(404).json({ error: "no favicon found" });
      return;
    }

    res.setHeader("Cache-Control", "public, max-age=86400");
    // fetchFavicon only returns allowlisted raster image types.
    res.type(favicon.contentType);
    res.send(favicon.body);
  });

  router.get("/trending", async (_req, res) => {
    const apiKey = secrets.tmdbApiKey;
    if (!apiKey) {
      res.json({});
      return;
    }
    res.json(await fetchTrendingCatalog(apiKey));
  });

  router.get("/jellyfin/:tileId", async (req, res) => {
    const { tileId } = req.params;
    const tile = registry.get(tileId);
    if (!tile) {
      res.status(404).json({ error: `no tile with id ${tileId}` });
      return;
    }

    const apiKey = secrets.jellyfinKey(tileId);
    if (!apiKey) {
      res.json(null);
      return;
    }

    res.json(await fetchJellyfinBanner(tile.base_url, apiKey));
  });

  return router;
}
