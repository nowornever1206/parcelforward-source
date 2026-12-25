// @vitest-environment node
import { describe, expect, test } from "vitest";
import { refuseSeedSecretsInProduction } from "@/server/db";

// Unit 10b: seed-time passwords and the seed TOTP secret never reach a real install.
describe("seed secrets in production", () => {
  test("refused with a message naming the variables", () => {
    for (const k of ["SEED_TOTP_SECRET", "SEED_DEMO_PASSWORD", "SEED_ADMIN_PASSWORD", "SEED_STAFF_PASSWORD"]) {
      expect(() => refuseSeedSecretsInProduction({ NODE_ENV: "production", [k]: "x" })).toThrow(new RegExp(`Refusing to start in production with ${k}`));
    }
  });

  test("allowed in development, when empty, and on the throw-away local E2E server", () => {
    expect(() => refuseSeedSecretsInProduction({ NODE_ENV: "development", SEED_DEMO_PASSWORD: "x" })).not.toThrow();
    expect(() => refuseSeedSecretsInProduction({ NODE_ENV: "production", SEED_DEMO_PASSWORD: " ", SEED_ADMIN_EMAIL: "a@b.c" })).not.toThrow();
    expect(() => refuseSeedSecretsInProduction({ NODE_ENV: "production", SEED_TOTP_SECRET: "x", E2E_TEST_SEEDS: "1" })).not.toThrow();
    // ...but not on a real install, which always has a DATABASE_URL.
    expect(() => refuseSeedSecretsInProduction({ NODE_ENV: "production", SEED_TOTP_SECRET: "x", E2E_TEST_SEEDS: "1", DATABASE_URL: "postgres://x@127.0.0.1/db" })).toThrow(/Refusing/);
  });
});
