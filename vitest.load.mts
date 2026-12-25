import { defineConfig } from "vitest/config";

// Load checks (tests/load). Kept out of the normal suite: they take minutes and are about speed, not
// correctness. Run them on purpose:
//   LOAD=1 npx vitest run --config vitest.load.mts
export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    environment: "node",
    include: ["tests/load/**/*.test.ts"],
    fileParallelism: false,
    testTimeout: 900_000,
  },
});
