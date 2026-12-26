import { Router } from "express";
import type { AppTileInput } from "@conduit/shared";
import { NotFoundError } from "../lib/errors.js";
import type { Registry } from "../lib/registry.js";
import type { SecretsStore } from "../lib/secrets.js";

function readInput(body: unknown): AppTileInput {
  const b = (body ?? {}) as Record<string, unknown>;
  return {
    name: String(b.name ?? ""),
    base_url: String(b.base_url ?? ""),
    icon_slug: b.icon_slug ? String(b.icon_slug) : null,
  };
}

/** Errors thrown here (and by `Registry`) become responses in
 * `middleware/errors.ts`: `ValidationError` is 400, `NotFoundError` 404. */
export function createTilesRouter(
  registry: Registry,
  secrets: SecretsStore,
): Router {
  const router = Router();

  router.get("/", (_req, res) => {
    res.json(registry.list());
  });

  router.post("/", (req, res) => {
    const tile = registry.add(readInput(req.body));
    res.status(201).json(tile);
  });

  router.post("/reorder", (req, res) => {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
    registry.reorder(ids);
    res.status(204).end();
  });

  router.put("/:id/jellyfin-key", (req, res) => {
    const { id } = req.params;
    if (!registry.get(id)) {
      throw new NotFoundError(`no tile with id ${id}`);
    }
    const apiKey = req.body?.apiKey ? String(req.body.apiKey).trim() : "";
    secrets.setJellyfinKey(id, apiKey || undefined);
    res.status(204).end();
  });

  router.put("/:id", (req, res) => {
    const tile = registry.update(req.params.id, readInput(req.body));
    res.json(tile);
  });

  router.delete("/:id", (req, res) => {
    const { id } = req.params;
    registry.remove(id);
    secrets.removeTile(id);
    res.status(204).end();
  });

  return router;
}
