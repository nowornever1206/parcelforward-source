// Unit 11: the VPS app refuses to start when a required variable is missing, instead of failing later on the
// first request (or, worse, running with a generated secret or unencrypted backups). Only names are reported,
// never values. Only node-free code here so src/instrumentation.ts and plain tests can load it.

import { totpKeyFromEnv } from "./crypto";
import { readPublicKey } from "./backup";

// Which production this is: the VPS. Vercel staging has no MEDIA_DIR / backup keys (Blob, provider backups),
// and the throw-away local E2E server (E2E_TEST_SEEDS=1) runs with NODE_ENV=production on purpose. That server
// has no DATABASE_URL (in-memory database); a VPS always has one, so a leftover E2E_TEST_SEEDS=1 in
// /etc/consolidation.env must not switch these checks off (audit 2026-12-06).
export function isThrowawayE2E(env: Record<string, string | undefined>): boolean {
  return env.E2E_TEST_SEEDS === "1" && !env.DATABASE_URL?.trim();
}
export function isVpsProduction(env: Record<string, string | undefined>): boolean {
  return env.NODE_ENV === "production" && env.VERCEL !== "1" && !isThrowawayE2E(env);
}

const set = (v: string | undefined) => Boolean(v?.trim());
const MIN_CRON_SECRET = 16;
const works = (fn: () => unknown) => { try { fn(); return true; } catch { return false; } };

function urlUser(url: string): string {
  try {
    return decodeURIComponent(new URL(url).username);
  } catch {
    return "";
  }
}

// Names (with a short reason when the value is present but unusable) of what is missing.
export function missingProductionEnv(env: Record<string, string | undefined>): string[] {
  const out: string[] = [];
  if (!set(env.DATABASE_URL)) out.push("DATABASE_URL");
  // pf_app has no DDL rights (unit 10b): migrations at start-up need the owner's URL.
  else if (urlUser(env.DATABASE_URL!) === "pf_app" && !set(env.DATABASE_URL_OWNER)) out.push("DATABASE_URL_OWNER");
  if (!set(env.SESSION_SECRET)) out.push("SESSION_SECRET");
  else if (env.SESSION_SECRET!.trim().length < 32) out.push("SESSION_SECRET (ít nhất 32 ký tự)");
  // The SLA route accepts either name (install.sh writes SLA_CRON_SECRET) and refuses a secret under 16 characters,
  // so the timer's curl would fail every run without a word (the retention purge would never happen).
  if (!set(env.CRON_SECRET) && !set(env.SLA_CRON_SECRET)) out.push("CRON_SECRET (hoặc SLA_CRON_SECRET)");
  else if ((env.SLA_CRON_SECRET || env.CRON_SECRET || "").length < MIN_CRON_SECRET) out.push(`SLA_CRON_SECRET (ít nhất ${MIN_CRON_SECRET} ký tự)`);
  if (!set(env.MEDIA_PURGE_SECRET)) out.push("MEDIA_PURGE_SECRET");
  else if (env.MEDIA_PURGE_SECRET!.length < MIN_CRON_SECRET) out.push(`MEDIA_PURGE_SECRET (ít nhất ${MIN_CRON_SECRET} ký tự)`);
  if (!set(env.BACKUP_PUBLIC_KEY)) out.push("BACKUP_PUBLIC_KEY");
  else if (!works(() => readPublicKey(env.BACKUP_PUBLIC_KEY))) out.push("BACKUP_PUBLIC_KEY (không đọc được khóa RSA từ 3072 bit)");
  if (!set(env.TOTP_ENC_KEY)) out.push("TOTP_ENC_KEY");
  else if (!works(() => totpKeyFromEnv(env))) out.push("TOTP_ENC_KEY (phải là base64 của 32 byte: openssl rand -base64 32)");
  if (!set(env.MEDIA_DIR)) out.push("MEDIA_DIR");
  if (env.DB_RLS === "off") out.push("DB_RLS=off (chỉ dùng tạm khi đang kết nối bằng chủ bảng)");
  return out;
}

export function assertProductionEnv(env: Record<string, string | undefined>): void {
  if (!isVpsProduction(env)) return;
  const missing = missingProductionEnv(env);
  if (missing.length) {
    throw new Error(`Refusing to start in production: missing ${missing.join(", ")}. Add them to the env file (/etc/consolidation.env), then restart.`);
  }
}
