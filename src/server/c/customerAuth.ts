import type { CStatus } from "@/lib/c/labels";
import { ServiceError, audit, type Actor } from "../audit";
import { randomToken, sha256 } from "../crypto";
import { asSystem, type Db } from "../db";
import { n } from "./core";

// Owner decision 12/12/2026: customers sign in with their Google account before the link opens.
// The first Google account that opens an order's link while signed in owns the order (c_customer_orders,
// one owner per order); from then on only that account opens it. "Đơn của tôi" lists the orders the account owns.
// The system owner can take an order off an account (a customer signed in with the wrong Google account).
// The link-device check (src/server/c/linkDevice.ts) stays as it was, on top of this.

export const CUSTOMER_SESSION_DAYS = 90;

export type CustomerSession = { id: number; email: string; name: string | null };

/** What to call the customer: the name on their Google account, else the part of the email before "@". */
export const customerDisplayName = (s: { email: string; name?: string | null }) => (s.name?.trim() || s.email.split("@")[0]);
export type GoogleProfile = { sub: string; email: string; name?: string };

/** Who the session cookie belongs to, or null. */
export async function customerForSession(db: Db, token: string | null | undefined): Promise<CustomerSession | null> {
  if (!token || token.length > 100) return null;
  const r = (await asSystem(db).query<{ id: number; email: string; name: string | null }>(
    "select a.id, a.email, a.name from c_customer_sessions s join c_customer_accounts a on a.id = s.account_id where s.token_hash = $1 and s.expires_at > now()",
    [sha256(token)],
  )).rows[0];
  return r ? { id: n(r.id), email: r.email, name: r.name ?? null } : null;
}

/** After Google confirmed who it is: the account (created the first time) and a new session. */
export async function googleSignIn(db: Db, p: GoogleProfile) {
  const q = asSystem(db);
  const acc = (await q.query<{ id: number }>(
    `insert into c_customer_accounts (google_sub, email, name) values ($1, $2, $3)
     on conflict (google_sub) do update set email = excluded.email, name = excluded.name, last_login_at = now() returning id`,
    [p.sub, p.email.slice(0, 200), (p.name ?? "").slice(0, 120) || null],
  )).rows[0];
  const token = randomToken();
  const expiresAt = new Date(Date.now() + CUSTOMER_SESSION_DAYS * 86400 * 1000);
  await q.query("insert into c_customer_sessions (token_hash, account_id, expires_at) values ($1, $2, $3)", [sha256(token), acc.id, expiresAt.toISOString()]);
  return { token, expiresAt, accountId: n(acc.id) };
}

// "ab***@gmail.com": enough for the customer to recognise their own account, not enough to read someone else's.
export const maskEmail = (e: string) => e.replace(/^(.{0,2})[^@]*(@.*)$/, "$1***$2");

/**
 * For the link page: signed in, and does this account own the order. The first signed-in account to open
 * the link takes it. `otherOwner` is the masked email of the account that owns it when it is not this one.
 */
export async function linkLoginState(db: Db, code: string, session: CustomerSession | null): Promise<{ signedIn: boolean; owns: boolean; otherOwner: string | null }> {
  if (!session) return { signedIn: false, owns: false, otherOwner: null };
  const q = asSystem(db);
  await q.query("insert into c_customer_orders (order_code, account_id) select $1, $2 where exists (select 1 from c_orders where code = $1) on conflict (order_code) do nothing", [code, session.id]);
  const r = (await q.query<{ account_id: number; email: string }>(
    "select m.account_id, a.email from c_customer_orders m join c_customer_accounts a on a.id = m.account_id where m.order_code = $1",
    [code],
  )).rows[0];
  const owns = Boolean(r) && n(r.account_id) === session.id;
  return { signedIn: true, owns, otherOwner: r && !owns ? maskEmail(r.email) : null };
}

/** Refuses a customer action on the link unless this browser is signed in as the order's Google account. */
export async function requireLinkLogin(db: Db, code: string, session: CustomerSession | null) {
  const s = await linkLoginState(db, code, session);
  if (!s.owns) throw new ServiceError(s.signedIn ? "Đơn này thuộc tài khoản Google khác." : "Đăng nhập bằng Google để tiếp tục.", "auth");
}

export async function customerLogout(db: Db, token: string | null | undefined) {
  if (token) await asSystem(db).query("delete from c_customer_sessions where token_hash = $1", [sha256(token)]);
}

/** "Đơn của tôi": the orders this account owns. No receiver or other personal data. */
export async function myOrders(db: Db, accountId: number) {
  return (await asSystem(db).query<{ code: string; status: CStatus; created_at: unknown; agency: string; route: string; quoted_at: unknown; quote_confirmed_at: unknown; send_mode: unknown }>(
    `select o.code, o.status, o.created_at, a.name as agency, r.name as route, o.quoted_at, o.quote_confirmed_at, o.send_mode
     from c_customer_orders m join c_orders o on o.code = m.order_code
     join agencies a on a.id = o.agency_id join routes r on r.id = o.route_id
     where m.account_id = $1 and o.erased_at is null order by o.created_at desc limit 200`,
    [accountId],
  )).rows;
}

/** System owner only: takes the order off its Google account; the next account to open the link takes it. */
export async function unbindOrderAccount(db: Db, actor: Actor, orderCode: string) {
  if (actor.type !== "staff" || actor.role !== "admin") throw new ServiceError("Chỉ chủ hệ thống được gỡ tài khoản khỏi đơn.", "forbidden");
  const r = await asSystem(db).query("delete from c_customer_orders where order_code = $1 returning 1", [orderCode]);
  if (!r.rows.length) throw new ServiceError("Đơn này chưa gắn tài khoản Google nào.");
  await audit(db, actor, "c.customer.account_unbound", orderCode, "success");
}

/** A customer who started an order while signed in owns it at once. */
export async function claimOrder(db: Db, accountId: number, code: string) {
  await asSystem(db).query("insert into c_customer_orders (order_code, account_id) values ($1, $2) on conflict (order_code) do nothing", [code, accountId]);
}

/** Does this account own the order (it may then see the order's status without the code + phone proof). */
export async function ownsOrder(db: Db, accountId: number, code: string) {
  return (await asSystem(db).query("select 1 from c_customer_orders where order_code = $1 and account_id = $2", [code, accountId])).rows.length > 0;
}

/**
 * "Đơn của tôi" → open an order that is still in progress. Only a hash of the link is stored, so the owner gets a
 * new link (the old one stops working; only this account could open it anyway). Trusted browsers are kept.
 * null = finished, cancelled or not this account's: the caller shows the tracking page instead.
 */
export async function reopenOwnedOrder(db: Db, session: CustomerSession, code: string): Promise<string | null> {
  const q = asSystem(db);
  if (!(await ownsOrder(db, session.id, code))) return null;
  const token = randomToken(24);
  const r = await q.query(
    `update c_orders set link_token_hash = $2, link_expires_at = greatest(link_expires_at, now() + interval '7 days'), updated_at = now()
     where code = $1 and erased_at is null and status not in ('delivered','refused','cancelled')
       and not (status = 'handed' and ellie_tracking is not null) returning 1`,
    [code, sha256(token)],
  );
  if (!r.rows.length) return null;
  await audit(db, { type: "customer", orderCode: code, method: "self" }, "c.order.link_reopened", code, "success");
  return token;
}
