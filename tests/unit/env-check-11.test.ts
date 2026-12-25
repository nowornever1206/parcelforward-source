// @vitest-environment node
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { describe, expect, test } from "vitest";
import { assertProductionEnv, missingProductionEnv } from "@/server/envCheck";

// Unit 11: the VPS app refuses to start without its required variables, naming them and never their values.
const PUBLIC_KEY = generateKeyPairSync("rsa", { modulusLength: 3072, publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs8", format: "pem" } }).publicKey;
const FULL = {
  NODE_ENV: "production",
  DATABASE_URL: "postgres://pf_app:secret-app-pw@127.0.0.1:5432/parcelforward",
  DATABASE_URL_OWNER: "postgres://pf_owner:secret-owner-pw@127.0.0.1:5432/parcelforward",
  SESSION_SECRET: "s".repeat(64),
  SLA_CRON_SECRET: "c".repeat(48),
  MEDIA_PURGE_SECRET: "m".repeat(64),
  BACKUP_PUBLIC_KEY: PUBLIC_KEY,
  TOTP_ENC_KEY: randomBytes(32).toString("base64"),
  MEDIA_DIR: "/var/lib/consolidation/media",
};

describe("production env check", () => {
  test("a complete VPS env passes", () => {
    expect(missingProductionEnv(FULL)).toEqual([]);
    expect(() => assertProductionEnv(FULL)).not.toThrow();
    expect(missingProductionEnv({ ...FULL, SLA_CRON_SECRET: undefined, CRON_SECRET: "x".repeat(20) })).toEqual([]);
  });

  test("lists every missing name, never a value", () => {
    for (const k of ["DATABASE_URL", "SESSION_SECRET", "MEDIA_PURGE_SECRET", "BACKUP_PUBLIC_KEY", "TOTP_ENC_KEY", "MEDIA_DIR"]) {
      expect(missingProductionEnv({ ...FULL, [k]: " " })[0]).toMatch(new RegExp(`^${k}`));
    }
    expect(missingProductionEnv({ ...FULL, SLA_CRON_SECRET: "" })).toEqual(["CRON_SECRET (hoặc SLA_CRON_SECRET)"]);
    expect(missingProductionEnv({ ...FULL, SESSION_SECRET: "short" })).toEqual(["SESSION_SECRET (ít nhất 32 ký tự)"]);
    let msg = "";
    try {
      assertProductionEnv({ ...FULL, DATABASE_URL_OWNER: "", TOTP_ENC_KEY: "", SESSION_SECRET: "short-secret-value" });
    } catch (err) {
      msg = (err as Error).message;
    }
    expect(msg).toMatch(/DATABASE_URL_OWNER, SESSION_SECRET \(ít nhất 32 ký tự\), TOTP_ENC_KEY/);
    for (const v of ["secret-app-pw", "short-secret-value", "BEGIN PUBLIC KEY"]) expect(msg).not.toContain(v);
  });

  test("a value that is present but unusable is named with the reason (audit 2026-12-06)", () => {
    expect(missingProductionEnv({ ...FULL, SLA_CRON_SECRET: "abc" })).toEqual(["SLA_CRON_SECRET (ít nhất 16 ký tự)"]); // the route would refuse it
    expect(missingProductionEnv({ ...FULL, MEDIA_PURGE_SECRET: "abc" })).toEqual(["MEDIA_PURGE_SECRET (ít nhất 16 ký tự)"]);
    expect(missingProductionEnv({ ...FULL, TOTP_ENC_KEY: "totp-key-value" })[0]).toMatch(/^TOTP_ENC_KEY \(phải là base64/);
    expect(missingProductionEnv({ ...FULL, BACKUP_PUBLIC_KEY: "pub-key-value" })[0]).toMatch(/^BACKUP_PUBLIC_KEY \(không đọc được/);
    expect(missingProductionEnv({ ...FULL, DB_RLS: "off" })[0]).toMatch(/^DB_RLS=off/);
  });

  test("owner URL only required when the app logs in as pf_app", () => {
    expect(missingProductionEnv({ ...FULL, DATABASE_URL_OWNER: "" })).toEqual(["DATABASE_URL_OWNER"]);
    expect(missingProductionEnv({ ...FULL, DATABASE_URL: "postgres://owner:x@db/app", DATABASE_URL_OWNER: "" })).toEqual([]);
  });

  test("not checked in development, on Vercel staging or on the local E2E server", () => {
    for (const env of [{ NODE_ENV: "development" }, { NODE_ENV: "production", VERCEL: "1" }, { NODE_ENV: "production", E2E_TEST_SEEDS: "1" }]) {
      expect(() => assertProductionEnv(env)).not.toThrow();
    }
    // A leftover E2E_TEST_SEEDS=1 in a real env file (it has a DATABASE_URL) does not switch the check off.
    expect(() => assertProductionEnv({ ...FULL, E2E_TEST_SEEDS: "1", SESSION_SECRET: "" })).toThrow(/SESSION_SECRET/);
    expect(() => assertProductionEnv({ NODE_ENV: "production" })).toThrow(/Refusing to start in production: missing DATABASE_URL/);
  });
});
