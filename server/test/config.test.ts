import { afterEach, describe, expect, it, vi } from "vitest";

// config.ts reads the environment at import time, so each case stubs the
// variable and imports a fresh copy.
async function cookieName(): Promise<string> {
  vi.resetModules();
  return (await import("../src/config.js")).COOKIE_NAME;
}

describe("COOKIE_NAME", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("defaults to conduit_session", async () => {
    vi.stubEnv("SESSION_COOKIE_NAME", undefined);
    expect(await cookieName()).toBe("conduit_session");
  });

  it("uses SESSION_COOKIE_NAME when set", async () => {
    vi.stubEnv("SESSION_COOKIE_NAME", "conduit_session_pr42");
    expect(await cookieName()).toBe("conduit_session_pr42");
  });

  it("ignores a blank SESSION_COOKIE_NAME", async () => {
    vi.stubEnv("SESSION_COOKIE_NAME", "  ");
    expect(await cookieName()).toBe("conduit_session");
  });
});
