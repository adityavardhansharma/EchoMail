import { defineConfig } from "vitest/config";

// Benchmarks only run on demand (pnpm bench), never with the normal test suite.
export default defineConfig({
  test: { environment: "node", include: ["scripts/bench/**/*.bench.test.ts"], testTimeout: 600_000, fileParallelism: false },
});
