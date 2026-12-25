import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  // Vite resolves the "@/*" alias from tsconfig.json natively.
  resolve: { tsconfigPaths: true },
  test: {
    setupFiles: ['tests/setup-pg.ts'],
    environment: 'jsdom',
    // Unit and integration tests live here. End-to-end tests (Playwright) are in tests/e2e.
    include: ['tests/unit/**/*.test.{ts,tsx}', 'tests/integration/**/*.test.{ts,tsx}'],
    // Each integration file boots its own PGlite (WASM Postgres); one per CPU overloads the machine and
    // first tests time out at 10 s. A few workers at a time keeps every test honest without longer timeouts.
    maxWorkers: 4,
  },
})
