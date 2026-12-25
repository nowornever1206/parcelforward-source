import { defineConfig, devices } from '@playwright/test'
import { E2E_DATA, E2E_ENV, E2E_PORT } from './tests/e2e/env'

// E2E_BASE_URL=https://… runs the same tests against a deployed copy (no local server is started).
// Use it only on a demo deployment: the tests create orders, trips and ledger entries there.
const REMOTE = process.env.E2E_BASE_URL

// End-to-end tests. Per Task 05 §11 they cover the customer, warehouse and admin journeys
// on the devices the Product Owner named (F-03): phones, tablets and computers.
// They run against a production build with a fresh database (no sample orders, no mocks).
export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: true,
  workers: process.env.CI ? 1 : 2,
  // WebKit emulation is slower under parallel load; give assertions more room before failing.
  expect: { timeout: 15_000 },
  // The full journey drives three browsers (customer, warehouse, admin); WebKit under load needs room.
  timeout: 240_000,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: REMOTE ?? `http://localhost:${E2E_PORT}`,
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'desktop-chrome', use: { ...devices['Desktop Chrome'] } },
    { name: 'iphone-safari', use: { ...devices['iPhone 14'] } },
    { name: 'ipad-safari', use: { ...devices['iPad Pro 11'] } },
    { name: 'android-chrome', use: { ...devices['Pixel 7'] } },
  ],
  webServer: REMOTE ? undefined : {
    // Start from an empty data folder every run so the tests prove the whole flow from scratch.
    // The Ellie price list (fixtures/pricing) is loaded into the fresh database before the server opens it, as
    // an owner does with scripts/pricing/import-ellie.task.ts (bang-gia.spec.ts needs it).
    command: `node -e "require('fs').rmSync('${E2E_DATA}',{recursive:true,force:true})" && npm run build && npx vitest run --config scripts/pricing/vitest.import.mts && npx next start -p ${E2E_PORT}`,
    url: `http://localhost:${E2E_PORT}/login`,
    env: {
      ...E2E_ENV, NODE_ENV: 'production',
      PRICE_FILE: 'fixtures/pricing/ellie-bang-gia-dai-ly-2026-11-13.xlsx', EFFECTIVE: '13.11.2026', ACTIVATE: '1',
      OWNER_EMAIL: 'owner@demo.test', OWNER_PASSWORD: E2E_ENV.SEED_DEMO_PASSWORD, OWNER_TOTP_SECRET: E2E_ENV.SEED_TOTP_SECRET,
    },
    reuseExistingServer: false,
    timeout: 300_000,
  },
})
