import { Router } from "express";
import type { ThemeSetting } from "@conduit/shared";
import { ValidationError } from "../lib/errors.js";
import type { PreferencesStore } from "../lib/preferences.js";
import type { SecretsStore } from "../lib/secrets.js";

const VALID_THEMES: ThemeSetting[] = ["light", "dark", "system"];

export function createPreferencesRouter(
  preferences: PreferencesStore,
  secrets: SecretsStore,
): Router {
  const router = Router();

  router.get("/", (_req, res) => {
    res.json(preferences.view());
  });

  router.put("/screensaver", (req, res) => {
    res.json(preferences.setScreensaverEnabled(Boolean(req.body?.enabled)));
  });

  router.put("/theme", (req, res) => {
    const theme = req.body?.theme;
    if (!VALID_THEMES.includes(theme)) {
      throw new ValidationError("invalid theme");
    }
    res.json(preferences.setTheme(theme));
  });

  router.put("/tmdb-key", (req, res) => {
    const apiKey = req.body?.apiKey ? String(req.body.apiKey).trim() : "";
    secrets.setTmdbKey(apiKey || undefined);
    res.json(preferences.view());
  });

  return router;
}
