import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../src/app.js";
import { DEMO_PASSPHRASE, DEMO_TILES, seedDemo } from "../src/preview/seed.js";

const serverDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

describe("preview seedDemo", () => {
  let dataDir: string;
  let server: Server;
  let baseUrl: string;
  let app: ReturnType<typeof createApp>;

  beforeEach(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "conduit-seed-test-"));
    app = createApp(dataDir);
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  async function loggedInAgent() {
    const agent = request.agent(app);
    const login = await agent
      .post("/api/auth/login")
      .send({ passphrase: DEMO_PASSPHRASE });
    expect(login.status).toBe(200);
    return agent;
  }

  it("refuses to run outside the demo profile", async () => {
    await expect(seedDemo(baseUrl, undefined)).rejects.toThrow(/demo/);
    await expect(seedDemo(baseUrl, "live")).rejects.toThrow(/demo/);
    const status = await request(app).get("/api/auth/status");
    expect(status.body.needsSetup).toBe(true);
  });

  it("sets the demo passphrase and adds the demo tiles on a fresh server", async () => {
    expect(await seedDemo(baseUrl, "demo")).toBe("seeded");

    const agent = await loggedInAgent();
    const tiles = await agent.get("/api/tiles");
    const names = tiles.body.map((t: { name: string }) => t.name);
    for (const tile of DEMO_TILES) expect(names).toContain(tile.name);
    // The default streaming lineup is still there, first.
    expect(names[0]).toBe("Netflix");
  });

  // The way preview.toml runs it (`node dist/preview/seed.js`), here through
  // tsx since the tests don't build dist/.
  function runCli(env: Record<string, string>) {
    return new Promise<{ code: number | null; output: string }>((resolve) => {
      const child = spawn(
        process.execPath,
        ["--import", "tsx", path.join(serverDir, "src/preview/seed.ts")],
        {
          cwd: serverDir,
          env: { PATH: process.env.PATH ?? "", ...env },
        },
      );
      let output = "";
      child.stdout.on("data", (d) => (output += String(d)));
      child.stderr.on("data", (d) => (output += String(d)));
      child.on("close", (code) => resolve({ code, output }));
    });
  }

  it("runs as a script against the server on PORT", async () => {
    const port = new URL(baseUrl).port;

    const refused = await runCli({ PORT: port });
    expect(refused.code).toBe(1);
    expect(refused.output).toMatch(/refusing to seed/);

    const seeded = await runCli({ PORT: port, PREVIEW_PROFILE: "demo" });
    expect(seeded.output).toMatch(/preview seed: seeded/);
    expect(seeded.code).toBe(0);

    const again = await runCli({ PORT: port, PREVIEW_PROFILE: "demo" });
    expect(again.output).toMatch(/preview seed: already-seeded/);
  });

  it("changes nothing once a passphrase exists", async () => {
    await seedDemo(baseUrl, "demo");
    const agent = await loggedInAgent();
    const [first] = (await agent.get("/api/tiles")).body;
    await agent.delete(`/api/tiles/${first.id}`);
    const before = (await agent.get("/api/tiles")).body;

    expect(await seedDemo(baseUrl, "demo")).toBe("already-seeded");
    expect((await agent.get("/api/tiles")).body).toEqual(before);
  });
});
