import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { createApp } from "../../src/app.js";
import { safeFetch } from "../../src/lib/http-fetch.js";

// Spelled out rather than imported, so the test pins the actual policy.
const PROXY_CSP =
  "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox";

vi.mock("../../src/lib/http-fetch.js", () => ({
  safeFetch: vi.fn(),
}));

/** Logs in on a fresh data dir and returns the agent and a seeded tile id. */
async function signedIn(dataDir: string) {
  const agent = request.agent(createApp(dataDir));
  await agent
    .post("/api/auth/setup")
    .send({ passphrase: "correct horse battery staple" });
  const tiles = await agent.get("/api/tiles");
  return { agent, tileId: tiles.body[0].id as string };
}

describe("/api/proxy/favicon", () => {
  let dataDir: string;

  beforeEach(() => {
    vi.resetAllMocks();
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "conduit-proxy-test-"));
  });

  afterEach(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it("serves an allowed image under the sandbox CSP", async () => {
    vi.mocked(safeFetch).mockResolvedValueOnce({
      status: 200,
      contentType: "image/png",
      body: Buffer.from("png-bytes"),
      finalUrl: "https://example.com/favicon.ico",
    });
    const { agent, tileId } = await signedIn(dataDir);

    const res = await agent
      .get(`/api/proxy/favicon?tileId=${tileId}`)
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on("data", (c: Buffer) => chunks.push(c));
        r.on("end", () => cb(null, Buffer.concat(chunks)));
      });
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toBe("image/png");
    expect(res.headers["content-security-policy"]).toBe(PROXY_CSP);
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.body).toEqual(Buffer.from("png-bytes"));
  });

  it("gives 404 when the upstream favicon is text/html", async () => {
    vi.mocked(safeFetch)
      .mockResolvedValueOnce({
        status: 200,
        contentType: "text/html",
        body: Buffer.from("<script>fetch('/api/tiles')</script>"),
        finalUrl: "https://example.com/favicon.ico",
      })
      .mockResolvedValueOnce({
        status: 200,
        contentType: "text/html",
        body: Buffer.from(`<link rel="icon" href="/evil.html">`),
        finalUrl: "https://example.com/",
      })
      .mockResolvedValueOnce({
        status: 200,
        contentType: "text/html",
        body: Buffer.from("<script>fetch('/api/tiles')</script>"),
        finalUrl: "https://example.com/evil.html",
      });
    const { agent, tileId } = await signedIn(dataDir);

    const res = await agent.get(`/api/proxy/favicon?tileId=${tileId}`);
    expect(res.status).toBe(404);
    expect(res.headers["content-type"]).toMatch(/^application\/json/);
    expect(res.headers["content-security-policy"]).toBe(PROXY_CSP);
  });

  it("sets the sandbox CSP on the other proxy routes too", async () => {
    const { agent } = await signedIn(dataDir);
    const res = await agent.get("/api/proxy/trending");
    expect(res.status).toBe(200);
    expect(res.headers["content-security-policy"]).toBe(PROXY_CSP);
  });
});
