import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["convex/**/*.test.ts", "src/**/*.test.ts", "workers/**/*.test.ts", "tests/**/*.test.ts"],
    testTimeout: 30_000,
    // The live suites share one deployment and its RESEND_API_BASE, so test files run one at a time.
    fileParallelism: false,
  },
});
