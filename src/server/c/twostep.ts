import { ServiceError, audit, type Actor, type StaffActor } from "../audit";
import { TOTP_ROLES, totpSecretOf } from "../auth";
import { type Db, type Queryable, asActor } from "../db";
import { newTotpSecret, otpauthUri, verifyTotp } from "../totp";
import { sealSecret, sha256, totpKeyFromEnv } from "../crypto";
import { run, staff } from "./core";
import { clear, failAttempt, minutesLeft, releaseAttempt, takeAttempt } from "./limits";

// Two-step sign-in (plan 11, R7; mandatory for owner, manager and partner since unit 10a). A 6-digit code from an
// authenticator app. Turning on: a new secret stays "pending" until the first code from the app proves it was
// scanned. Turning off needs a current code. Lost phone: the owner resets a manager's or partner's; an owner's is
// reset only on the server (npm run create-owner -- --reset). Every change ends the account's other sessions.
// Secrets are sealed with TOTP_ENC_KEY (unit 10a, M2).

const ROLES = TOTP_ROLES;
const TOTP_MAX_FAILURES = 5;
const TOTP_LOCK_MINUTES = 15;
export const STEPUP_MINUTES = 5;
const totpKey = (userId: number) => `totp:${userId}`;

export const OWNER_RESET_BY_SCRIPT = "Không đặt lại mật khẩu hay xác thực 2 bước của tài khoản chủ hệ thống trên màn hình. Người quản trị máy chủ chạy: npm run create-owner -- --reset.";

export async function totpStatus(db: Db, actor: Actor) {
  db = asActor(db, actor);
  const a = staff(actor, ROLES);
  const r = (await db.query<{ totp_enabled_at: unknown }>("select totp_enabled_at from staff_users where id = $1", [a.id])).rows[0];
  return { enabled: Boolean(r?.totp_enabled_at) };
}

export async function startTotp(db: Db, actor: Actor) {
  db = asActor(db, actor);
  const a = staff(actor, ROLES);
  const u = (await db.query<{ email: string; totp_enabled_at: unknown }>("select email, totp_enabled_at from staff_users where id = $1", [a.id])).rows[0];
  if (u.totp_enabled_at) throw new ServiceError("Xác thực 2 bước đang bật. Tắt trước nếu muốn đổi điện thoại.");
  // Unit 10a (M2): never store a new secret in plain text on a production install.
  if (process.env.NODE_ENV === "production" && !totpKeyFromEnv()) {
    throw new ServiceError("Máy chủ chưa cấu hình khóa mã hóa (TOTP_ENC_KEY). Báo người quản trị máy chủ trước khi bật xác thực 2 bước.");
  }
  const secret = newTotpSecret();
  await db.query("update staff_users set totp_pending_secret = $2 where id = $1", [a.id, sealSecret(secret)]);
  return { secret, uri: otpauthUri(secret, u.email) };
}

async function withTotpLock<T>(db: Db, userId: number, fn: () => Promise<T>): Promise<T> {
  const key = totpKey(userId);
  const slot = await takeAttempt(db, key, TOTP_MAX_FAILURES); // counted before the check: parallel bursts
  if ("until" in slot) throw new ServiceError(`Nhập sai mã 2 bước quá nhiều lần. Thử lại sau ${minutesLeft(slot.until)} phút.`, "locked");
  try {
    const out = await fn();
    await clear(db, key);
    return out;
  } catch (err) {
    if (!(err instanceof ServiceError && err.code === "auth")) await releaseAttempt(db, key);
    else if (await failAttempt(db, key, slot.count, TOTP_MAX_FAILURES, TOTP_LOCK_MINUTES)) {
      throw new ServiceError(`Nhập sai mã 2 bước ${TOTP_MAX_FAILURES} lần: tạm khóa ${TOTP_LOCK_MINUTES} phút.`, "locked");
    }
    throw err;
  }
}

const otherSessions = "delete from sessions where user_id = $1 and ($2::text is null or token_hash <> $2)";

export async function confirmTotp(db: Db, actor: Actor, code: string, keepToken?: string) {
  db = asActor(db, actor);
  const keepTokenHash = keepToken ? sha256(keepToken) : null;
  const a = staff(actor, ROLES);
  return withTotpLock(db, a.id, () => run(db, a, "c.account.totp_enabled", null, async (tx) => {
    const u = (await tx.query<{ totp_pending_secret: string | null }>("select totp_pending_secret from staff_users where id = $1 for update", [a.id])).rows[0];
    if (!u.totp_pending_secret) throw new ServiceError("Bấm \"Bật xác thực 2 bước\" để lấy mã QR trước.");
    const pending = totpSecretOf(u.totp_pending_secret);
    const step = pending === null ? null : verifyTotp(pending, code);
    if (step === null) throw new ServiceError("Mã chưa đúng. Kiểm tra giờ trên điện thoại rồi nhập mã đang hiện.", "auth");
    await tx.query("update staff_users set totp_secret = totp_pending_secret, totp_pending_secret = null, totp_enabled_at = now(), totp_last_step = $2 where id = $1", [a.id, step]);
    // Every other session ends (audit 21/11/2026, unit 10a): one opened with the password alone must not survive.
    // The session that just proved the code is kept.
    await tx.query(otherSessions, [a.id, keepTokenHash]);
    return {};
  }));
}

export async function disableTotp(db: Db, actor: Actor, code: string, keepToken?: string) {
  db = asActor(db, actor);
  const a = staff(actor, ROLES);
  return withTotpLock(db, a.id, () => run(db, a, "c.account.totp_disabled", null, async (tx) => {
    const u = (await tx.query<{ totp_secret: string | null; totp_last_step: string | number | null }>(
      "select totp_secret, totp_last_step from staff_users where id = $1 for update",
      [a.id],
    )).rows[0];
    const secret = u.totp_secret ? totpSecretOf(u.totp_secret) : null;
    const step = secret ? verifyTotp(secret, code) : null;
    if (step === null || (u.totp_last_step !== null && step <= Number(u.totp_last_step))) {
      throw new ServiceError("Mã xác thực không đúng hoặc đã dùng. Chờ mã mới rồi nhập lại.", "auth");
    }
    await tx.query("update staff_users set totp_secret = null, totp_pending_secret = null, totp_enabled_at = null, totp_last_step = null where id = $1", [a.id]);
    await tx.query(otherSessions, [a.id, keepToken ? sha256(keepToken) : null]);
    return {};
  }));
}

/** The owner resets a manager's / partner's two-step sign-in (lost phone). Never an owner's (unit 10a): server script only. */
export async function resetTotp(db: Db, actor: Actor, userId: number) {
  db = asActor(db, actor);
  const a = staff(actor, ["admin"]);
  return run(db, a, "c.account.totp_reset", null, async (tx) => {
    const t = (await tx.query<{ role: string }>("select role from staff_users where id = $1 for update", [Number(userId)])).rows[0];
    if (!t) throw new ServiceError("Không tìm thấy tài khoản.", "not_found");
    if (t.role === "admin") throw new ServiceError(OWNER_RESET_BY_SCRIPT, "forbidden");
    await tx.query("update staff_users set totp_secret = null, totp_pending_secret = null, totp_enabled_at = null, totp_last_step = null where id = $1", [Number(userId)]);
    await tx.query("delete from sessions where user_id = $1", [Number(userId)]);
    return { userId: Number(userId) };
  }, (r) => r);
}

/* ------------------------------------------------------------ step-up */

// Unit 10a (H3): a fresh code from the phone, valid STEPUP_MINUTES for this session only (kept in the sessions row).
// Same replay rule as sign-in: a code (step) is used once. Wrong codes count toward the same 5 / 15 min lock.
export async function stepUp(db: Db, actor: Actor, token: string | undefined, code: string) {
  db = asActor(db, actor);
  const a = staff(actor, ROLES);
  if (!token) throw new ServiceError("Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại.", "auth");
  await withTotpLock(db, a.id, async () => {
    const u = (await db.query<{ totp_secret: string | null }>("select totp_secret from staff_users where id = $1", [a.id])).rows[0];
    const secret = u?.totp_secret ? totpSecretOf(u.totp_secret) : null;
    const step = secret ? verifyTotp(secret, String(code ?? "")) : null;
    const claimed = step === null ? [] : (await db.query("update staff_users set totp_last_step = $2 where id = $1 and (totp_last_step is null or totp_last_step < $2) returning id", [a.id, step])).rows;
    if (!claimed.length) {
      await audit(db, a, "c.account.stepup", null, "failure");
      throw new ServiceError("Mã xác thực không đúng hoặc đã dùng. Chờ mã mới rồi nhập lại.", "auth");
    }
    await db.query("update sessions set stepup_at = now() where token_hash = $1 and user_id = $2", [sha256(token), a.id]);
    await audit(db, a, "c.account.stepup", null, "success");
  });
}

export async function stepUpFresh(q: Queryable, token: string | undefined): Promise<boolean> {
  if (!token) return false;
  const { rows } = await q.query("select 1 from sessions where token_hash = $1 and expires_at > now() and stepup_at > now() - ($2 || ' minutes')::interval", [sha256(token), String(STEPUP_MINUTES)]);
  return rows.length > 0;
}

/* ------------------------------------------------------- session list */

// Unit 10a (L3): "Phiên đăng nhập" on the password page. Ids are a short prefix of the token hash (never the token).
export async function listSessions(q: Queryable, actor: StaffActor, token: string | undefined) {
  q = asActor(q, actor);
  const current = token ? sha256(token) : "";
  const { rows } = await q.query<{ token_hash: string; label: string | null; created_at: unknown; expires_at: unknown }>(
    "select token_hash, label, created_at, expires_at from sessions where user_id = $1 and expires_at > now() order by created_at desc limit 50",
    [actor.id],
  );
  const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : String(v));
  return rows.map((r) => ({ id: r.token_hash.slice(0, 12), label: r.label ?? "Không rõ", createdAt: iso(r.created_at), expiresAt: iso(r.expires_at), current: r.token_hash === current }));
}

export async function revokeOtherSessions(db: Db, actor: StaffActor, token: string | undefined) {
  db = asActor(db, actor);
  if (!token) throw new ServiceError("Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại.", "auth");
  return run(db, actor, "c.account.sessions_revoked", null, async (tx) => {
    const r = await tx.query("delete from sessions where user_id = $1 and token_hash <> $2 returning 1", [actor.id, sha256(token)]);
    return { count: r.rows.length };
  }, (r) => r);
}
