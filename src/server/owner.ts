import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";

// D4: create the first system-owner (role admin) account. The customer types the password; it is
// never in the source code or the logs. Used by scripts/create-owner.mjs (run while the server is
// stopped: PGlite is single-process). Only node: imports here so plain Node can load this file.

export const OWNER_MIN_LENGTH = 10; // same rule as accounts.ts

type Q = { query<T>(sql: string, params?: unknown[]): Promise<{ rows: T[] }> };

export type OwnerInput = { email: string; name: string; password: string; confirm: string; forceAdditional?: boolean };

export class OwnerError extends Error {}

// PGlite writes postmaster.pid while a process has the folder open and removes it on close.
export function dataDirLocked(dataDir: string): boolean {
  return existsSync(join(dataDir, "postmaster.pid"));
}

export async function createOwner(db: Q, input: OwnerInput, hash: (pw: string) => Promise<string>): Promise<{ id: number; email: string }> {
  const email = String(input.email ?? "").trim().toLowerCase();
  const name = String(input.name ?? "").trim();
  const password = String(input.password ?? "");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new OwnerError("Email không hợp lệ.");
  if (!name) throw new OwnerError("Tên không được để trống.");
  if (password.length < OWNER_MIN_LENGTH) throw new OwnerError(`Mật khẩu cần ít nhất ${OWNER_MIN_LENGTH} ký tự.`);
  if (password !== String(input.confirm ?? "")) throw new OwnerError("Hai lần nhập mật khẩu không khớp.");
  if ((await db.query("select 1 from staff_users where email = $1", [email])).rows.length) throw new OwnerError("Email này đã tồn tại.");
  if (!input.forceAdditional) {
    const admins = (await db.query("select 1 from staff_users where role = 'admin' and active")).rows.length;
    if (admins > 0) throw new OwnerError("Hệ thống đã có tài khoản chủ. Dùng --force-additional nếu thật sự cần thêm một chủ nữa.");
  }
  const r = await db.query<{ id: number }>(
    "insert into staff_users (email, name, role, password_hash) values ($1,$2,'admin',$3) returning id",
    [email, name, await hash(password)],
  );
  await db.query(
    "insert into audit_log (actor_type, actor_label, action, outcome, detail) values ('system','Hệ thống','c.account.owner_created','success',$1)",
    [JSON.stringify({ email, id: Number(r.rows[0].id) })],
  );
  return { id: Number(r.rows[0].id), email };
}

// Unit 10a: an owner account's password and two-step sign-in are never reset from the web screens (one stolen
// owner session must not take over another owner). On the server, with the app stopped:
//   npm run create-owner -- --reset
// New password, two-step sign-in cleared (the owner turns it on again at the next sign-in), every session ended.
export async function resetOwner(db: Q, input: { email: string; password: string; confirm: string }, hash: (pw: string) => Promise<string>): Promise<{ id: number; email: string }> {
  const email = String(input.email ?? "").trim().toLowerCase();
  const password = String(input.password ?? "");
  if (password.length < OWNER_MIN_LENGTH) throw new OwnerError(`Mật khẩu cần ít nhất ${OWNER_MIN_LENGTH} ký tự.`);
  if (password !== String(input.confirm ?? "")) throw new OwnerError("Hai lần nhập mật khẩu không khớp.");
  const u = (await db.query<{ id: number }>("select id from staff_users where email = $1 and role = 'admin'", [email])).rows[0];
  if (!u) throw new OwnerError("Không có tài khoản chủ hệ thống với email này.");
  const id = Number(u.id);
  await db.query(
    "update staff_users set password_hash = $2, totp_secret = null, totp_pending_secret = null, totp_enabled_at = null, totp_last_step = null, active = true where id = $1",
    [id, await hash(password)],
  );
  await db.query("delete from sessions where user_id = $1", [id]);
  // Also the per-account delay counter (key format from accounts.ts loginAccountKey).
  await db.query("delete from c_attempts where (key like 'login:%' and right(key, $2) = $1) or key = $3",
    [`:${email}`, email.length + 1, `loginacct:${createHash("sha256").update(email).digest("hex").slice(0, 32)}`]);
  await db.query(
    "insert into audit_log (actor_type, actor_label, action, outcome, detail) values ('system','Hệ thống','c.account.owner_reset','success',$1)",
    [JSON.stringify({ email, id })],
  );
  return { id, email };
}
