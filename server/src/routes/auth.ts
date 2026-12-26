import { Router } from "express";
import type { AuthStatus } from "@conduit/shared";
import { COOKIE_NAME, SESSION_MAX_AGE_MS } from "../config.js";
import { hasValidSession } from "../middleware/auth.js";
import {
  createSessionToken,
  hashPassphrase,
  verifyPassphrase,
} from "../lib/session-auth.js";
import { ValidationError } from "../lib/errors.js";
import type { SecretsStore } from "../lib/secrets.js";

function setSessionCookie(
  res: import("express").Response,
  req: import("express").Request,
  secrets: SecretsStore,
): void {
  const token = createSessionToken(
    secrets.sessionSigningKey,
    SESSION_MAX_AGE_MS,
  );
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: req.secure,
    maxAge: SESSION_MAX_AGE_MS,
  });
}

export function createAuthRouter(secrets: SecretsStore): Router {
  const router = Router();

  router.get("/status", (req, res) => {
    const status: AuthStatus = {
      authenticated: hasValidSession(req, secrets),
      needsSetup: secrets.needsSetup,
    };
    res.json(status);
  });

  router.post("/setup", (req, res) => {
    if (!secrets.needsSetup) {
      res.status(409).json({ error: "a passphrase is already set" });
      return;
    }
    const passphrase = String(req.body?.passphrase ?? "");
    if (passphrase.length < 8) {
      throw new ValidationError("passphrase must be at least 8 characters");
    }
    const { hash, salt } = hashPassphrase(passphrase);
    secrets.setPassphrase(hash, salt);
    setSessionCookie(res, req, secrets);
    res.json({ authenticated: true, needsSetup: false } satisfies AuthStatus);
  });

  router.post("/login", (req, res) => {
    const stored = secrets.passphrase;
    if (!stored) {
      res.status(409).json({ error: "no passphrase set — run setup first" });
      return;
    }
    const passphrase = String(req.body?.passphrase ?? "");
    if (!verifyPassphrase(passphrase, stored.hash, stored.salt)) {
      res.status(401).json({ error: "incorrect passphrase" });
      return;
    }
    setSessionCookie(res, req, secrets);
    res.json({ authenticated: true, needsSetup: false } satisfies AuthStatus);
  });

  router.post("/logout", (_req, res) => {
    res.clearCookie(COOKIE_NAME);
    res.status(204).end();
  });

  return router;
}
