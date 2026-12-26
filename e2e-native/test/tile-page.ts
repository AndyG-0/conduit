import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

const PAGE = `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Conduit e2e tile</title></head>
  <body><h1 id="e2e-tile">Conduit e2e tile</h1></body>
</html>`;

export interface TilePage {
  /** What the e2e tile's `base_url` is set to. */
  url: string;
  /** Resolves once a webview (not the app's favicon fetcher) loads `url`. */
  waitForWebviewLoad(timeoutMs: number): Promise<void>;
  close(): Promise<void>;
}

/**
 * Serves the page the e2e tile opens, on 127.0.0.1 and a free port, so
 * opening a tile never reaches a real streaming site.
 *
 * Seeing the request arrive is how a test knows the tile's webview opened,
 * without having to drive that separate webview. The app's favicon fallback
 * (`fetch_favicon` in src-tauri/src/favicon.rs) also fetches this page, from
 * Rust with no User-Agent, so only browser requests count.
 */
export async function startTilePage(): Promise<TilePage> {
  let webviewLoaded = false;
  const waiters: (() => void)[] = [];

  const server = createServer((req, res) => {
    if (req.url !== "/tile.html") {
      res.writeHead(404).end();
      return;
    }
    if (req.headers["user-agent"]?.startsWith("Mozilla/")) {
      webviewLoaded = true;
      waiters.splice(0).forEach((resolve) => resolve());
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(PAGE);
  });
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}/tile.html`,
    waitForWebviewLoad(timeoutMs) {
      if (webviewLoaded) return Promise.resolve();
      return new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error("the tile's webview never loaded its page")),
          timeoutMs,
        );
        waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    },
    close() {
      // The tile's webview keeps its connection open; don't wait on it.
      server.closeAllConnections();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
