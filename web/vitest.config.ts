import { defineConfig } from "vitest/config";

// A separate config (rather than a `test` block in vite.config.ts) so the
// test run doesn't load the vite-plugin-pwa/workbox build plugin.
export default defineConfig({
  test: {
    // The web views build and query real DOM, so tests run under jsdom
    // rather than the `node` environment shared/ and server/ use.
    environment: "jsdom",
    include: ["src/**/*.{test,spec}.ts"],
    // `pnpm test` (root) runs this suite and writes
    // coverage/cobertura-coverage.xml for the coverage gate. Coverage is
    // measured over every src file (`coverage.include`), not just the ones
    // the tests load, so a src file with no tests counts as 0% instead of
    // silently dropping out of the total.
    coverage: {
      enabled: true,
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: ["src/**/*.{test,spec}.ts", "src/vite-env.d.ts"],
      reporter: ["text-summary", "cobertura"],
      reportsDirectory: "coverage",
    },
  },
});
