import { ServiceError, audit, type Actor } from "../audit";
import { now } from "../clock";
import { auditLoginFailure, login, sessionSecret } from "../auth";
import { hashPassword, hmac, sha256, verifyPassword } from "../crypto";
import { type Db, type Queryable, asActor, asSystem } from "../db";
import { flushOutboundAlerts, n, run, staff } from "./core";
import { clear, failAttempt, minutesLeft, recordFailure, releaseAttempt, takeAttempt } from "./limits";
import { OWNER_RESET_BY_SCRIPT } from "./twostep";

// Accounts (plan 04: H3.5).
//  - Everyone changes their own password (current password required).
//  - Only the system owner resets passwords and locks / unlocks accounts.
//  - Sign-in: 5 wrong tries for one email FROM ONE CLIENT ADDRESS lock that email for that address 15 minutes,
//    even for the right password. Counted per email (existing or not), so the lock does not reveal which
//    accounts exist. Audit 21/11/2026: the lock used to be per email only, so anyone could keep the owner
//    locked out for good by typing wrong passwords every 15 minutes; now it only locks the guesser's address.
//    One address that fails LOGIN_CLIENT_MAX_FAILURES times over any emails is locked for all of them.
// Adding staff (owner: any role; agency manager: staff / driver of their own agency) is in dashboard.createAccount.

export const LOGIN_MAX_FAILURES = 5;
export const LOGIN_LOCK_MINUTES = 15;
export const LOGIN_CLIENT_MAX_FAILURES = 20;
const MIN_LENGTH = 10;

const clientPart = (client: string) => sha256(client || "unknown").slice(0, 32); // the address itself is never stored
const loginKey = (email: string, client: string) => `login:${clientPart(client)}:${email.trim().toLowerCase()}`;
const loginClientKey = (client: string) => `loginip:${clientPart(client)}`;
// Unit 10a (M1): a guesser spread over many addresses still slows down per account. From the LOGIN_DELAY_FROM-th
// failure in a row (any address) each try must wait 2^(n-LOGIN_DELAY_FROM) s, at most LOGIN_DELAY_MAX_SECONDS, after
// the last failure. Short on purpose: a long per-account lock would let anyone keep the owner out (audit 21/11/2026).
// Unknown emails count too (no hint which exist); the key holds a hash, never the typed text.
export const LOGIN_DELAY_FROM = 10;
export const LOGIN_DELAY_MAX_SECONDS = 60;
const loginAccountKey = (email: string) => `loginacct:${sha256(email.trim().toLowerCase()).slice(0, 32)}`;
export async function loginDelaySeconds(q: Queryable, email: string): Promise<number> {
  const r = (await q.query<{ failures: number; updated_at: unknown }>("select failures, updated_at from c_attempts where key = $1", [loginAccountKey(email)])).rows[0];
  if (!r || n(r.failures) < LOGIN_DELAY_FROM) return 0;
  const wait = Math.min(LOGIN_DELAY_MAX_SECONDS, 2 ** (n(r.failures) - LOGIN_DELAY_FROM));
  const last = new Date(r.updated_at instanceof Date ? r.updated_at : String(r.updated_at)).getTime();
  return Math.max(0, Math.ceil((last + wait * 1000 - now().getTime()) / 1000));
}

// The lockouts of one email, from every address.
async function clearLoginLocks(q: Queryable, email: string) {
  const tail = `:${email.trim().toLowerCase()}`;
  await q.query("delete from c_attempts where (key like 'login:%' and right(key, $2) = $1) or key = $3", [tail, tail.length, loginAccountKey(email)]);
}
const pwChangeKey = (userId: number) => `pwchange:${userId}`;

// Unit 11: owner's own alert channel (Telegram etc., src/server/c/alerts.ts) for lockouts and owner sign-ins from a
// new address. The address itself is never stored or sent: a keyed hash tells "seen before" apart.
const securityAlert = (message: string) => flushOutboundAlerts([{ kind: "security", message }]);
const ipKeyOf = (client: string) => hmac(sessionSecret(), `ip:${client || "unknown"}`).slice(0, 16);

async function alertNewOwnerAddress(db: Db, userId: number, ipKey: string, email: string) {
  const seen = await asSystem(db).query<{ n: number }>(
    "select count(*)::int as n from audit_log where action = 'auth.login' and outcome = 'success' and actor_id = $1 and detail->>'ipKey' = $2",
    [userId, ipKey],
  );
  if (n(seen.rows[0]?.n) <= 1) securityAlert(`Chủ hệ thống ${email} vừa đăng nhập từ một địa chỉ mạng mới. Nếu không phải bạn: đổi mật khẩu và báo người quản trị máy chủ.`);
}

async function knownAddress(db: Db, email: string, ipKey: string) {
  const r = await asSystem(db).query(
    `select 1 from audit_log l join staff_users u on u.id = l.actor_id
     where u.email = $1 and l.action = 'auth.login' and l.outcome = 'success' and l.detail->>'ipKey' = $2 limit 1`,
    [email.trim().toLowerCase(), ipKey],
  );
  return r.rows.length > 0;
}

async function alertLock(db: Db, email: string, what: "email" | "client") {
  if (what === "client") return securityAlert(`Một địa chỉ mạng đăng nhập sai ${LOGIN_CLIENT_MAX_FAILURES} lần: bị chặn ${LOGIN_LOCK_MINUTES} phút.`);
  const clean = email.trim().toLowerCase();
  // Only existing accounts are named: a typed text that is not an account may be a phone or a name.
  const known = (await db.query("select 1 from staff_users where email = $1", [clean])).rows.length > 0;
  securityAlert(known ? `Tài khoản ${clean} bị khóa ${LOGIN_LOCK_MINUTES} phút sau ${LOGIN_MAX_FAILURES} lần sai mật khẩu từ một địa chỉ.` : `Một email không có tài khoản bị khóa ${LOGIN_LOCK_MINUTES} phút sau ${LOGIN_MAX_FAILURES} lần thử.`);
}

export async function loginWithLimit(db: Db, email: string, password: string, otp?: string, remember?: boolean, client = "unknown", label?: string) {
  const key = loginKey(email, client);
  const clientKeyName = loginClientKey(client);
  // Both slots are taken before the password is checked (security review 2026-12-05: parallel bursts).
  const spray = await takeAttempt(db, clientKeyName, LOGIN_CLIENT_MAX_FAILURES);
  if ("until" in spray) {
    await auditLoginFailure(db, email, "client_locked");
    throw new ServiceError(`Đăng nhập sai quá nhiều lần từ máy này. Thử lại sau ${minutesLeft(spray.until)} phút.`, "locked");
  }
  const slot = await takeAttempt(db, key, LOGIN_MAX_FAILURES);
  if ("until" in slot) {
    await releaseAttempt(db, clientKeyName);
    await auditLoginFailure(db, email, "locked");
    throw new ServiceError(`Đăng nhập sai quá nhiều lần, tài khoản tạm khóa. Thử lại sau ${minutesLeft(slot.until)} phút.`, "locked");
  }
  const ipKey = ipKeyOf(client);
  let r: Awaited<ReturnType<typeof login>>;
  // Everything between taking the slots and the result sits in this try, so any refusal or fault gives them back.
  try {
    // The delay must not keep the real user out: an address this account already signed in from skips it
    // (a guesser on fresh addresses still waits; the per-address lock above still applies).
    const delay = await loginDelaySeconds(db, email);
    if (delay && !(await knownAddress(db, email, ipKey))) {
      await auditLoginFailure(db, email, "delayed");
      throw new ServiceError(`Đăng nhập sai nhiều lần. Chờ ${delay} giây rồi thử lại.`, "locked");
    }
    r = await login(db, email, password, otp, remember, label, ipKey);
  } catch (err) {
    if (err instanceof ServiceError && err.code === "auth") {
      await recordFailure(db, loginAccountKey(email), Number.MAX_SAFE_INTEGER, 0); // counter only; the delay above uses it
      if (await failAttempt(db, clientKeyName, spray.count, LOGIN_CLIENT_MAX_FAILURES, LOGIN_LOCK_MINUTES)) await alertLock(db, email, "client");
      if (await failAttempt(db, key, slot.count, LOGIN_MAX_FAILURES, LOGIN_LOCK_MINUTES)) {
        await alertLock(db, email, "email");
        throw new ServiceError(`Đăng nhập sai ${LOGIN_MAX_FAILURES} lần: tài khoản tạm khóa ${LOGIN_LOCK_MINUTES} phút.`, "locked");
      }
    } else {
      await releaseAttempt(db, clientKeyName); // e.g. "enter your 6-digit code": the password was right
      await releaseAttempt(db, key);
    }
    throw err;
  }
  await clear(db, key);
  await clear(db, loginAccountKey(email));
  await releaseAttempt(db, clientKeyName);
  if (r.user.role === "admin") await alertNewOwnerAddress(db, r.user.id, ipKey, email.trim().toLowerCase());
  return r;
}

function checkLength(pw: string) {
  if (String(pw ?? "").trim().length < MIN_LENGTH) throw new ServiceError(`Mật khẩu mới cần ít nhất ${MIN_LENGTH} ký tự (không tính khoảng trắng thừa).`);
}

export async function changeOwnPassword(db: Db, actor: Actor, current: string, next: string, keepToken?: string) {
  db = asActor(db, actor);
  const a = staff(actor, ["admin", "manager", "staff", "driver", "partner"]);
  const key = pwChangeKey(a.id);
  const slot = await takeAttempt(db, key, LOGIN_MAX_FAILURES);
  if ("until" in slot) {
    await audit(db, a, "c.account.password_changed", null, "failure", { reason: "locked" });
    throw new ServiceError(`Nhập sai mật khẩu hiện tại quá nhiều lần. Thử lại sau ${minutesLeft(slot.until)} phút.`, "locked");
  }
  const row = (await db.query<{ password_hash: string }>("select password_hash from staff_users where id = $1", [a.id])).rows[0];
  if (!row || !(await verifyPassword(String(current ?? ""), row.password_hash))) {
    await audit(db, a, "c.account.password_changed", null, "failure", { reason: "current" });
    if (await failAttempt(db, key, slot.count, LOGIN_MAX_FAILURES, LOGIN_LOCK_MINUTES)) {
      throw new ServiceError(`Nhập sai mật khẩu hiện tại ${LOGIN_MAX_FAILURES} lần: tạm khóa đổi mật khẩu ${LOGIN_LOCK_MINUTES} phút.`, "locked");
    }
    throw new ServiceError("Mật khẩu hiện tại không đúng.");
  }
  await clear(db, key);
  checkLength(next);
  if (next === current) throw new ServiceError("Mật khẩu mới phải khác mật khẩu hiện tại.");
  const hash = await hashPassword(next);
  await run(db, a, "c.account.password_changed", null, async (tx) => {
    await tx.query("update staff_users set password_hash = $1 where id = $2", [hash, a.id]);
    // Revoke all other active sessions on password change so lost/shared devices are signed out immediately.
    if (keepToken) {
      await tx.query("delete from sessions where user_id = $1 and token_hash <> $2", [a.id, sha256(keepToken)]);
    } else {
      await tx.query("delete from sessions where user_id = $1", [a.id]);
    }
  });
}

async function target(db: Db, id: number) {
  const r = (await db.query<{ id: number; email: string; role: string }>("select id, email, role from staff_users where id = $1", [Number(id)])).rows[0];
  if (!r) throw new ServiceError("Không tìm thấy tài khoản.", "not_found");
  return { id: n(r.id), email: r.email, role: r.role };
}

export async function resetPassword(db: Db, actor: Actor, id: number, password: string) {
  db = asActor(db, actor);
  const a = staff(actor, ["admin"]);
  const t = await target(db, id);
  if (t.role === "admin") throw new ServiceError(OWNER_RESET_BY_SCRIPT, "forbidden"); // unit 10a: server script only
  checkLength(password);
  const hash = await hashPassword(password);
  await run(db, a, "c.account.password_reset", null, async (tx) => {
    await tx.query("update staff_users set password_hash = $1 where id = $2", [hash, t.id]);
    await tx.query("delete from sessions where user_id = $1", [t.id]);
    await clearLoginLocks(tx, String(t.email));
  }, () => ({ id: t.id }));
}

export async function setAccountActive(db: Db, actor: Actor, id: number, active: boolean) {
  db = asActor(db, actor);
  const a = staff(actor, ["admin"]);
  if (Number(id) === a.id && !active) throw new ServiceError("Không thể tự khóa tài khoản của mình.");
  const t = await target(db, id);
  await run(db, a, active ? "c.account.unlocked" : "c.account.locked", null, async (tx) => {
    await tx.query("update staff_users set active = $1 where id = $2", [Boolean(active), t.id]);
    if (!active) await tx.query("delete from sessions where user_id = $1", [t.id]);
    else await clearLoginLocks(tx, String(t.email)); // unlocking also lifts a sign-in lockout
  }, () => ({ id: t.id }));
}
