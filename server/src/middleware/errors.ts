import type { NextFunction, Request, Response } from "express";
import { NotFoundError, ValidationError } from "../lib/errors.js";

/**
 * The one place errors become HTTP responses, so the same kind of failure
 * gets the same status on every route. Express 5 forwards both thrown errors
 * and rejected promises from route handlers here.
 */
export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (res.headersSent) {
    next(err);
    return;
  }
  if (err instanceof NotFoundError) {
    res.status(404).json({ error: err.message });
    return;
  }
  if (err instanceof ValidationError) {
    res.status(400).json({ error: err.message });
    return;
  }
  // body-parser's own errors (e.g. malformed JSON) carry a client status and
  // a message that is safe to show.
  const httpErr = (err ?? {}) as {
    status?: unknown;
    expose?: unknown;
    message?: unknown;
  };
  if (
    typeof httpErr.status === "number" &&
    httpErr.status >= 400 &&
    httpErr.status < 500 &&
    httpErr.expose === true
  ) {
    res.status(httpErr.status).json({ error: String(httpErr.message) });
    return;
  }
  console.error(err);
  res.status(500).json({ error: "internal server error" });
}
