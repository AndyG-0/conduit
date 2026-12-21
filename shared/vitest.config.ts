import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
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
      exclude: ["src/**/*.{test,spec}.ts"],
      reporter: ["text-summary", "cobertura"],
      reportsDirectory: "coverage",
    },
  },
});
