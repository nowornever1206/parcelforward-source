import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { normalizeOrderCode } from "@/lib/orderCode";
import { normalizeVnPhone } from "@/lib/phone";
import { ServiceError, audit, requireRole, type Actor, type Role, type StaffActor } from "./audit";
import { hashPassword, hmac, openSecret, randomToken, safeEqual, sha256, verifyPassword } from "./crypto";
import { asCustomer, getSettings, num, type Db, type Queryable, asActor } from "./db";
import { logError } from "./log";

/* ------------------------------------------------------------- secrets */

let cachedSecret: string | null = null;

// Signs customer access cookies. Taken from SESSION_SECRET, or generated once and kept next to the data.
export function sessionSecret(): string {
  if (cachedSecret) return cachedSecret;
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 32) {
    cachedSecret = process.env.SESSION_SECRET;
    return cachedSecret;
  }
  if (process.env.VERCEL === "1" && process.env.ALLOW_EPHEMERAL_STORAGE !== "1") {
    throw new Error("Production Vercel deployment requires SESSION_SECRET (>= 32 chars).");
  }
  const file = `${process.env.DATA_DIR ?? ".data/pg"}-secret`;
  if (existsSync(file)) {
    cachedSecret = readFileSync(file, "utf8").trim();
  } else {
    mkdirSync(dirname(file), { recursive: true });
    cachedSecret = randomToken(48);
    writeFileSync(file, cachedSecret, { mode: 0o600 });
  }
  return cachedSecret;
}

// Unit 10a (M6): a search term or phone in the audit log only as a keyed hash: the same term matches, the text never shows.
export const termKey = (kind: string, value: string) => hmac(sessionSecret(), `${kind}:${value.trim().toLowerCase()}`).slice(0, 16);

/* -------------------------------------------------------- staff sessions */

// Precomputed dummy scrypt hash so unknown emails take the same CPU time as real accounts (prevents timing enumeration).
const DUMMY_HASH = "scrypt$00000000000000000000000000000000$00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000";

// Unit 03: text typed for an account that does not exist may be a phone or a name, and the audit log can never
// be erased. For those only a keyed hash is kept, enough to see the same wrong entry tried again.
export async function auditLoginFailure(db: Db, email: string, reason: string, known?: boolean) {
  const clean = email.trim().toLowerCase();
  const exists = known ?? (await db.query("select 1 from staff_users where email = $1", [clean])).rows.length > 0;
  const who = exists ? { email: clean } : { emailKey: hmac(sessionSecret(), `login:${clean}`).slice(0, 16) };
  await audit(db, { type: "system" }, "auth.login", null, "failure", { ...who, reason });
}

// Unit 10a (H2): these roles must have two-step sign-in; until it is on, their session only reaches the setup page.
export const TOTP_ROLES: Role[] = ["admin", "manager", "partner"];
export const OWNER_REMEMBER_MAX_DAYS = 7;

// The stored secret, opened with TOTP_ENC_KEY; null when it cannot be opened (key missing or wrong).
export function totpSecretOf(stored: string): string | null {
  try {
    return openSecret(stored);
  } catch (err) {
    logError("auth/totp-secret", err instanceof Error ? new Error(err.message === "totp_key_missing" ? "totp_key_missing" : "totp_secret_unreadable") : err);
    return null;
  }
}

// ipKey (unit 11): keyed hash of the client address, kept in the success row so a new address can be noticed.
export async function login(db: Db, email: string, password: string, otp?: string, remember?: boolean, label?: string, ipKey?: string): Promise<{ token: string; user: StaffActor; expiresAt: Date; remember: boolean; needsTotp: boolean }> {
  const clean = email.trim().toLowerCase();
  const { rows } = await db.query<{ id: number; name: string; role: Role; agency_id: number | null; password_hash: string; active: boolean; totp_secret: string | null; totp_enabled_at: unknown; totp_last_step: string | number | null }>(
    "select id, name, role, agency_id, password_hash, active, totp_secret, totp_enabled_at, totp_last_step from staff_users where email = $1",
    [clean],
  );
  const user = rows[0];
  const ok = await verifyPassword(password, user ? user.password_hash : DUMMY_HASH);
  if (!user || !ok || !user.active) {
    // One message for every case, so nobody can learn which accounts exist.
    await auditLoginFailure(db, clean, !user ? "unknown" : !ok ? "password" : "inactive", Boolean(user));
    throw new ServiceError("Email hoặc mật khẩu không đúng, hoặc tài khoản đã bị khóa.", "auth");
  }
  const s = await getSettings(db);
  const token = randomToken();
  const isRemembered = remember === true;
  // Unit 10a (L3): the owner's "remember me" lasts at most 7 days whatever the setting says.
  const rememberDays = Math.max(1, num(s, "session_remember_days") || 30);
  const ttlMs = isRemembered
    ? (user.role === "admin" ? Math.min(rememberDays, OWNER_REMEMBER_MAX_DAYS) : rememberDays) * 86400 * 1000
    : num(s, "session_hours") * 3600 * 1000;
  const expiresAt = new Date(Date.now() + ttlMs);
  // Tied to the hash that was checked: a password reset that committed while the (slow) check ran must not
  // leave a session behind (audit 2026-12-06).
  const made = await db.query(
    "insert into sessions (token_hash, user_id, expires_at, label) select $1, id, $3, $4 from staff_users where id = $2 and password_hash = $5 and active returning 1",
    [sha256(token), user.id, expiresAt.toISOString(), label ? browserLabel(label) : null, user.password_hash],
  );
  if (!made.rows.length) throw new ServiceError("Email hoặc mật khẩu không đúng, hoặc tài khoản đã bị khóa.", "auth");
  const actor: StaffActor = { type: "staff", id: Number(user.id), name: user.name, role: user.role, agencyId: user.agency_id === null ? null : Number(user.agency_id) };
  await audit(db, actor, "auth.login", null, "success", { remember: isRemembered, ...(ipKey ? { ipKey } : {}) });
  return { token, user: actor, expiresAt, remember: isRemembered, needsTotp: false };
}

// A short browser name for the session list ("Chrome · Android"); never the full user agent.
export function browserLabel(ua: string): string {
  const b = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Trình duyệt";
  const os = /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iOS" : /Windows/.test(ua) ? "Windows" : /Mac OS/.test(ua) ? "macOS" : /Linux/.test(ua) ? "Linux" : "";
  return os ? `${b} · ${os}` : b;
}

// needsTotp: an owner / manager / partner account without two-step sign-in (unit 10a); the caller limits it to the setup page.
export async function sessionForToken(q: Queryable, token: string | undefined): Promise<{ user: StaffActor; needsTotp: boolean } | null> {
  if (!token) return null;
  const { rows } = await q.query<{ id: number; name: string; role: Role; agency_id: number | null; agency_code: string | null; totp_on: boolean }>(
    `select u.id, u.name, u.role, u.agency_id, a.code as agency_code, (u.totp_enabled_at is not null and u.totp_secret is not null) as totp_on
     from sessions s join staff_users u on u.id = s.user_id
     left join agencies a on a.id = u.agency_id
     where s.token_hash = $1 and s.expires_at > now() and u.active`,
    [sha256(token)],
  );
  const u = rows[0];
  if (!u) return null;
  return {
    user: { type: "staff", id: Number(u.id), name: u.name, role: u.role, agencyId: u.agency_id === null ? null : Number(u.agency_id), agencyCode: u.agency_code ?? null },
    needsTotp: false,
  };
}

export async function userForToken(q: Queryable, token: string | undefined): Promise<StaffActor | null> {
  return (await sessionForToken(q, token))?.user ?? null;
}

export async function logout(q: Queryable, token: string | undefined): Promise<void> {
  if (token) await q.query("delete from sessions where token_hash = $1", [sha256(token)]);
}

/* ------------------------------------------------------ staff accounts */

// Unit 10a (L2): the same words whatever the reason, so the form does not confirm which emails have accounts.
export const EMAIL_TAKEN = "Không tạo được tài khoản với email này. Dùng email khác.";

export async function listStaff(q: Queryable) {
  const { rows } = await q.query<{ id: number; email: string; name: string; role: string; active: boolean; created_at: unknown }>(
    "select id, email, name, role, active, created_at from staff_users order by id",
  );
  return rows.map((r) => ({ id: Number(r.id), email: r.email, name: r.name, role: r.role as "staff" | "admin", active: r.active, createdAt: String(r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at) }));
}

export async function createStaff(db: Db, actor: Actor, input: { email: string; name: string; role: string; password: string }) {
  db = asActor(db, actor);
  const admin = requireRole(actor, ["admin"]);
  const email = input.email.trim().toLowerCase();
  const name = input.name.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !name) throw new ServiceError("Nhập họ tên và email hợp lệ.");
  if (input.role !== "staff" && input.role !== "admin") throw new ServiceError("Vai trò không hợp lệ.");
  if (input.password.length < 10) throw new ServiceError("Mật khẩu cần ít nhất 10 ký tự.");
  const exists = await db.query("select 1 from staff_users where email = $1", [email]);
  if (exists.rows.length) throw new ServiceError(EMAIL_TAKEN);
  await db.query("insert into staff_users (email, name, role, password_hash) values ($1,$2,$3,$4)", [email, name, input.role, await hashPassword(input.password)]);
  await audit(db, admin, "staff.created", null, "success", { email, role: input.role });
}

export async function setStaffActive(db: Db, actor: Actor, id: number, active: boolean) {
  db = asActor(db, actor);
  const admin = requireRole(actor, ["admin"]);
  if (id === admin.id && !active) throw new ServiceError("Không thể tự khóa tài khoản của mình.");
  await db.query("update staff_users set active = $1 where id = $2", [active, id]);
  if (!active) await db.query("delete from sessions where user_id = $1", [id]);
  await audit(db, admin, active ? "staff.unlocked" : "staff.locked", null, "success", { id });
}

export async function resetStaffPassword(db: Db, actor: Actor, id: number, password: string) {
  db = asActor(db, actor);
  const admin = requireRole(actor, ["admin"]);
  if (password.length < 10) throw new ServiceError("Mật khẩu cần ít nhất 10 ký tự.");
  await db.query("update staff_users set password_hash = $1 where id = $2", [await hashPassword(password), id]);
  await db.query("delete from sessions where user_id = $1", [id]);
  await audit(db, admin, "staff.password_reset", null, "success", { id });
}

/* ------------------------------------------- customer lookup (B-08, B-16) */

async function attemptState(q: Queryable, key: string) {
  const { rows } = await q.query<{ failures: number; locked_until: unknown }>("select failures, locked_until from lookup_attempts where key = $1", [key]);
  return rows[0];
}

// Throttling by order code and by phone number, never by network address (N-03 e, B-16).
async function isLocked(q: Queryable, keys: string[]): Promise<boolean> {
  for (const k of keys) {
    const st = await attemptState(q, k);
    if (st?.locked_until && new Date(String(st.locked_until instanceof Date ? st.locked_until.toISOString() : st.locked_until)).getTime() > Date.now()) return true;
  }
  return false;
}

async function recordFailure(q: Queryable, keys: string[], maxFailures: number, lockMinutes: number) {
  for (const k of keys) {
    await q.query(
      `insert into lookup_attempts (key, failures, window_started_at) values ($1, 1, now())
       on conflict (key) do update set failures = case when lookup_attempts.window_started_at < now() - interval '1 hour' then 1 else lookup_attempts.failures + 1 end,
         window_started_at = case when lookup_attempts.window_started_at < now() - interval '1 hour' then now() else lookup_attempts.window_started_at end`,
      [k],
    );
    await q.query(
      `update lookup_attempts set locked_until = now() + ($2 || ' minutes')::interval, failures = 0, window_started_at = now()
       where key = $1 and failures >= $3`,
      [k, String(lockMinutes), maxFailures],
    );
  }
}

const NEUTRAL = "Không tìm thấy đơn khớp thông tin. Hãy kiểm tra lại mã đơn và số điện thoại.";

export async function lookupOrder(db: Db, rawCode: string, rawPhone: string): Promise<{ code: string }> {
  const code = normalizeOrderCode(rawCode);
  const phone = normalizeVnPhone(rawPhone);
  const keys = [`code:${code}`, `phone:${phone}`];
  const s = await getSettings(db);
  const actor: Actor = { type: "customer", orderCode: code, method: "code+sender_phone" };
  db = asCustomer(db, code); // unit 10b: the lookup only ever sees the one order it names
  // A locked phone does not refuse the right code + phone pair (security review 2026-12-05): anyone who knows a
  // sender's phone could otherwise keep the real customer out with 5 wrong codes. Codes are random, so the
  // phone lock is not what stops guessing; it only changes the wrong-try message below.
  if (await isLocked(db, [keys[0]])) {
    await audit(db, actor, "lookup", null, "failure", { reason: "locked" });
    throw new ServiceError(`Bạn đã thử sai quá nhiều lần. Vui lòng thử lại sau ${num(s, "lookup_lock_minutes")} phút.`, "locked");
  }
  // International orders (orders) and consolidation orders (c_orders) share one lookup page and code format.
  const { rows } = await db.query<{ code: string }>(
    "select code from orders where code = $1 and sender_phone_norm = $2 union all select code from c_orders where code = $1 and sender_phone_norm = $2 and erased_at is null",
    [code, phone],
  );
  if (rows.length === 0) {
    await recordFailure(db, keys, num(s, "lookup_max_failures"), num(s, "lookup_lock_minutes"));
    await audit(db, actor, "lookup", null, "failure", { reason: "no_match" });
    if (await isLocked(db, [keys[1]])) throw new ServiceError(`Bạn đã thử sai quá nhiều lần. Vui lòng thử lại sau ${num(s, "lookup_lock_minutes")} phút.`, "locked");
    throw new ServiceError(NEUTRAL, "not_found");
  }
  await db.query("delete from lookup_attempts where key = any($1)", [keys]);
  await audit(db, actor, "lookup", code, "success");
  return { code };
}

// The customer cookie proves code + phone were verified for ONE order, for a limited time.
export function customerToken(code: string, ttlMinutes = 120): string {
  const exp = Date.now() + ttlMinutes * 60 * 1000;
  const body = `${code}.${exp}`;
  return `${body}.${hmac(sessionSecret(), body)}`;
}

export function customerCodeFromToken(token: string | undefined): string | null {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [code, exp, sig] = parts;
  if (!safeEqual(sig, hmac(sessionSecret(), `${code}.${exp}`))) return null;
  if (Number(exp) < Date.now()) return null;
  return code;
}

// Signed returning-customer browser cookie (Spec 5.2): proves THIS browser belongs to (customerId, profileVersion),
// so Agency B's staff cannot open a draft /k/[token] on their own device to extract Agency A's PII,
// and GDPR erasure immediately invalidates previously minted cookies by bumping profileVersion.
export function customerProfileToken(customerId: number, version = 1, ttlDays = 180): string {
  const exp = Date.now() + ttlDays * 86400 * 1000;
  const body = `cp2.${customerId}.${version}.${exp}`;
  return `${body}.${hmac(sessionSecret(), body)}`;
}

export function customerProfileFromToken(token: string | undefined): { id: number; version: number } | null {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 5 || parts[0] !== "cp2") return null;
  const [prefix, idStr, verStr, exp, sig] = parts;
  const body = `${prefix}.${idStr}.${verStr}.${exp}`;
  if (!safeEqual(sig, hmac(sessionSecret(), body))) return null;
  if (Number(exp) < Date.now()) return null;
  const id = Number(idStr);
  const version = Number(verStr);
  return Number.isInteger(id) && id > 0 && Number.isInteger(version) && version > 0 ? { id, version } : null;
}
