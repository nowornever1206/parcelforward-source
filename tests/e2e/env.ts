// Test-only settings for the end-to-end server. The server starts on its own port with a fresh,
// throw-away database folder and these seeded test accounts. Never real credentials.
export const E2E_PORT = Number(process.env.E2E_PORT ?? 3100);
export const E2E_DATA = process.env.E2E_DATA ?? ".data/e2e";

export const ADMIN = { email: "admin@e2e.test", password: "e2e-admin-password-1", name: "Admin E2E" };
export const STAFF = { email: "staff@e2e.test", password: "e2e-staff-password-1", name: "Kho E2E" };
// Demo accounts of the consolidation area (src/server/c/seed.ts) share this test-only password.
// Against a deployed demo (E2E_BASE_URL), pass its demo password in E2E_DEMO_PASSWORD.
export const DEMO_PASSWORD = process.env.E2E_DEMO_PASSWORD ?? "e2e-demo-password-1";
// Unit 10a: two-step sign-in is mandatory for owner / manager / partner. The seeded accounts are enrolled with this
// test-only secret (base32) and the tests compute codes from it (tests/e2e/totp.ts). Never a real secret.
export const SEED_TOTP_SECRET = process.env.E2E_TOTP_SECRET ?? "KRSXG5CTMVRXEZLUMUZDAMRWGE2DAMBQ";

export const E2E_ENV: Record<string, string> = {
  DATA_DIR: `${E2E_DATA}/pg`,
  MEDIA_DIR: `${E2E_DATA}/media`,
  SESSION_SECRET: "e2e-only-session-secret-0123456789abcdef",
  INSECURE_COOKIES: "1", // plain http://localhost during tests
  SEED_ADMIN_EMAIL: ADMIN.email,
  SEED_ADMIN_PASSWORD: ADMIN.password,
  SEED_ADMIN_NAME: ADMIN.name,
  SEED_STAFF_EMAIL: STAFF.email,
  SEED_STAFF_PASSWORD: STAFF.password,
  SEED_STAFF_NAME: STAFF.name,
  SEED_DEMO_PASSWORD: DEMO_PASSWORD,
  SEED_TOTP_SECRET,
  // Unit 10b: the server runs as production, which refuses seed secrets unless this throw-away server says so.
  E2E_TEST_SEEDS: "1",
  // Test-only key: the server runs as production, which refuses to store TOTP secrets unencrypted.
  TOTP_ENC_KEY: "ZTJlLW9ubHktdG90cC1lbmMta2V5LTMyLWJ5dGVzISE=",
  // Web Push off in E2E (set, so a value in .env.local is not loaded): real delivery cannot be tested here.
  VAPID_PUBLIC_KEY: "", VAPID_PRIVATE_KEY: "", VAPID_SUBJECT: "",
};
