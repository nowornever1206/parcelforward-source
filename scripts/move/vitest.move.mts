import { defineConfig } from "vitest/config";

// Unit 11: runs scripts/move/move-to-postgres.task.ts with the app's own modules (see deploy/move-to-postgres.sh).
export default defineConfig({
  root: process.cwd(),
  resolve: { tsconfigPaths: true },
  test: { include: ["scripts/move/move-to-postgres.task.ts"], environment: "node", maxWorkers: 1, testTimeout: 3_600_000, silent: false },
});
