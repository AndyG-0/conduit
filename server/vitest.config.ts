import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.{test,spec}.ts"],
    // `pnpm test` (root) runs this suite and writes
    // coverage/cobertura-coverage.xml for the coverage gate. Coverage is
    // measured over the files the tests load (Vitest's default), so a src
    // file with no tests at all does not count against the total.
    coverage: {
      enabled: true,
      provider: "v8",
      reporter: ["text-summary", "cobertura"],
      reportsDirectory: "coverage",
    },
  },
});
