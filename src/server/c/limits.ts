import { normalizeOrderCode } from "@/lib/orderCode";
import { ServiceError, audit, type Actor } from "../audit";
import { now } from "../clock";
import { sha256 } from "../crypto";
import { getSettings, num, type Db, type Queryable, asActor } from "../db";
import { pickup } from "./handover";
import { loadOrder, n, notify, staff } from "./core";
import { linkByToken } from "./orders";

// Limits on guessing (plan H1.5). After N wrong tries (setting c_code_max_failures, default 5) the
// key is locked for c_code_lock_minutes (default 15). While locked every try is refused, even a
// correct one. A correct try outside a lock resets the count.
//  - receive code (6 digits on the customer's phone): counted per order; the agency is notified.
//  - customer link: a wrong link cannot be tied to an order, so it is counted per client address.

export async function lockedUntil(q: Queryable, key: string): Promise<Date | null> {
  const r = (await q.query<{ locked_until: unknown }>("select locked_until from c_attempts where key = $1", [key])).rows[0];
  if (!r?.locked_until) return null;
  const until = new Date(r.locked_until instanceof Date ? r.locked_until : String(r.locked_until));
  return until.getTime() > now().getTime() ? until : null;
}

// Returns true when this failure starts a lock.
export async function recordFailure(q: Queryable, key: string, max: number, lockMinutes: number): Promise<boolean> {
  const at = now();
  const { rows } = await q.query<{ failures: number }>(
    `insert into c_attempts (key, failures, updated_at) values ($1, 1, $2)
     on conflict (key) do update set failures = c_attempts.failures + 1, updated_at = excluded.updated_at returning failures`,
    [key, at.toISOString()],
  );
  if (n(rows[0].failures) < max) return false;
  await q.query("update c_attempts set failures = 0, locked_until = $2 where key = $1", [key, new Date(at.getTime() + lockMinutes * 60000).toISOString()]);
  return true;
}

// Counts a try BEFORE it is checked (security review 2026-12-05): with read-lock-then-record-failure, a burst
// of parallel tries all read "not locked" and all get checked. One statement takes the slot, so at most `max`
// tries per lock window are ever checked. Returns the lock end when refused, else this try's number.
export async function takeAttempt(q: Queryable, key: string, max: number): Promise<{ until: Date } | { count: number }> {
  const at = now();
  const r = (await q.query<{ failures: number; locked_until: unknown }>(
    `insert into c_attempts (key, failures, updated_at) values ($1, 1, $2)
     on conflict (key) do update set updated_at = excluded.updated_at,
       failures = case when c_attempts.locked_until > $2::timestamptz then c_attempts.failures else c_attempts.failures + 1 end
     returning failures, locked_until`,
    [key, at.toISOString()],
  )).rows[0];
  const locked = r.locked_until ? new Date(r.locked_until instanceof Date ? r.locked_until : String(r.locked_until)) : null;
  if (locked && locked.getTime() > at.getTime()) return { until: locked };
  const count = n(r.failures);
  if (count <= max) return { count };
  // More tries in flight than allowed: refuse this one and give the slot back, but write no lock: only a wrong
  // try (failAttempt) locks, so two parallel right submits never lock the account (review 2026-12-06).
  await releaseAttempt(q, key);
  return { until: new Date(at.getTime() + 60000) };
}

// After a wrong try taken with takeAttempt: starts the lock when it was the last allowed one (true).
export async function failAttempt(q: Queryable, key: string, count: number, max: number, lockMinutes: number): Promise<boolean> {
  if (count < max) return false;
  await q.query("update c_attempts set failures = 0, locked_until = $2 where key = $1", [key, new Date(now().getTime() + lockMinutes * 60000).toISOString()]);
  return true;
}

// A right try gives its slot back without wiping earlier failures (shared keys, e.g. one office address).
export async function releaseAttempt(q: Queryable, key: string) {
  await q.query("update c_attempts set failures = greatest(failures - 1, 0) where key = $1", [key]);
}

export async function clear(q: Queryable, key: string) {
  await q.query("delete from c_attempts where key = $1", [key]);
}

export const minutesLeft = (until: Date) => Math.max(1, Math.ceil((until.getTime() - now().getTime()) / 60000));

/* ------------------------------------------------------ receive code */

export async function pickupWithLimit(db: Db, actor: Actor, rawCode: string, pin: string, scanned: string[], opId?: string, clientAt?: string) {
  db = asActor(db, actor);
  const a = staff(actor, ["driver", "staff", "manager"]); // plan 09 R2: counter staff take drop-off goods
  const code = normalizeOrderCode(rawCode);
  const o = await loadOrder(db, a, code);
  const key = `pin:${o.code}`;
  const s = await getSettings(db);
  const max = num(s, "c_code_max_failures"), mins = num(s, "c_code_lock_minutes");
  const slot = await takeAttempt(db, key, max);
  if ("until" in slot) {
    await audit(db, a, "c.handover.pickup", o.code, "failure", { reason: "locked" });
    throw new ServiceError(`Nhập sai mã nhận hàng quá nhiều lần, đơn đang tạm khóa. Thử lại sau ${minutesLeft(slot.until)} phút.`, "locked");
  }
  if (o.status === "declared" && String(o.pickup_code) !== String(pin).trim()) {
    const locked = await db.transaction(async (tx) => {
      const l = await failAttempt(tx, key, slot.count, max, mins);
      await audit(tx, a, "c.handover.pickup", o.code, "failure", { reason: "wrong_code", locked: l });
      if (l) await notify(tx, { agencyId: n(o.agency_id), kind: "pickup_locked", subject: o.code, message: `Đơn ${o.code}: nhập sai mã nhận hàng ${max} lần, tạm khóa ${mins} phút. Kiểm tra tài xế ${a.name}.` });
      return l;
    });
    throw new ServiceError(locked
      ? `Mã nhận hàng không đúng. Đã sai ${max} lần: đơn tạm khóa ${mins} phút và đại lý đã được báo.`
      : "Mã nhận hàng không đúng. Quét lại mã QR trên điện thoại của khách.");
  }
  try {
    const r = await pickup(db, a, o.code, pin, scanned, opId, clientAt);
    await clear(db, key);
    return r;
  } catch (err) {
    await releaseAttempt(db, key); // the PIN was right; another refusal is not a guess
    throw err;
  }
}

/* ------------------------------------------------------ customer link */

export type LinkGate = { status: "ok"; code: string } | { status: "closed"; code: string; cancelled: boolean } | { status: "invalid" } | { status: "locked"; minutes: number };

// What a customer action says when the link no longer opens the form (unit 01).
export function linkRefusal(gate: LinkGate): ServiceError {
  if (gate.status === "locked") return new ServiceError(LINK_LOCKED_MESSAGE(gate.minutes), "locked");
  if (gate.status === "closed") return new ServiceError(gate.cancelled ? "Đơn đã hủy. Liên hệ đại lý nếu bạn vẫn muốn gửi hàng." : "Đơn đã xong, link chỉ còn để tra cứu. Xem trạng thái ở trang Theo dõi đơn.", "locked");
  return new ServiceError("Link không hợp lệ hoặc đã hết hạn. Liên hệ đại lý để nhận link mới.", "auth");
}

export async function linkGate(db: Db, token: string, client: string): Promise<LinkGate> {
  const key = `link:${sha256(client || "unknown").slice(0, 32)}`; // the address itself is never stored
  const until = await lockedUntil(db, key);
  const customer = (method: string): Actor => ({ type: "customer", orderCode: "", method });
  if (until) {
    await audit(db, customer("link"), "c.link.opened", null, "failure", { reason: "locked" });
    return { status: "locked", minutes: minutesLeft(until) };
  }
  const link = await linkByToken(db, String(token ?? ""));
  // A valid link does not reset the count (audit 21/11/2026): opening one's own link between guesses must not
  // wipe the guesses. Counters with no lock go after a quiet day (housekeeping).
  if (link?.open) return { status: "ok", code: link.code };
  // A real link of a finished, cancelled or expired order is not a guess: no failure counted.
  if (link) return { status: "closed", code: link.code, cancelled: link.status === "cancelled" };
  const s = await getSettings(db);
  await recordFailure(db, key, num(s, "c_code_max_failures"), num(s, "c_code_lock_minutes"));
  await audit(db, customer("link"), "c.link.opened", null, "failure", { reason: "invalid" });
  return { status: "invalid" };
}

// Public "Tạo yêu cầu gửi hàng" form: at most NEW_ORDERS_PER_HOUR new requests per client address per
// hour, so nobody can flood the order list with junk from a script. The window starts at the first
// request; the address itself is never stored.
export const NEW_ORDERS_PER_HOUR = 20;
export async function newOrderGate(db: Db, client: string) {
  const key = `ship:${sha256(client || "unknown").slice(0, 32)}`;
  const at = now();
  // One statement counts and reads (review 2026-12-05): a read-then-write let a parallel burst all pass.
  const r = (await db.query<{ failures: number; updated_at: unknown }>(
    `insert into c_attempts (key, failures, updated_at) values ($1, 1, $2)
     on conflict (key) do update set locked_until = null,
       failures = case when c_attempts.updated_at > $2::timestamptz - interval '1 hour' then c_attempts.failures + 1 else 1 end,
       updated_at = case when c_attempts.updated_at > $2::timestamptz - interval '1 hour' then c_attempts.updated_at else excluded.updated_at end
     returning failures, updated_at`,
    [key, at.toISOString()],
  )).rows[0];
  if (n(r.failures) > NEW_ORDERS_PER_HOUR) {
    const start = new Date(r.updated_at instanceof Date ? r.updated_at : String(r.updated_at));
    throw new ServiceError(`Bạn đã tạo quá nhiều yêu cầu. Vui lòng thử lại sau ${Math.max(1, Math.ceil((start.getTime() + 3600_000 - at.getTime()) / 60000))} phút.`, "locked");
  }
}

export const LINK_LOCKED_MESSAGE =(minutes: number) => `Mở link sai quá nhiều lần. Vui lòng thử lại sau ${minutes} phút.`;
