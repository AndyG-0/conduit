/** The request names something that doesn't exist (HTTP 404). */
export class NotFoundError extends Error {
  override name = "NotFoundError";
}

/** The request's input is invalid (HTTP 400). */
export class ValidationError extends Error {
  override name = "ValidationError";
}
