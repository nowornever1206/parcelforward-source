import { allowedFrom } from "@/lib/c/orderFlow";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomInt } from "node:crypto";
import { ServiceError, audit, requireRole, type Actor, type Role, type StaffActor } from "../audit";
import { type Db, type Queryable, asActor } from "../db";
import type { OutboundAlert } from "./alerts";

// Shared rules of the consolidation area.
// Isolation (plan Q3/decision 3): the agency always comes from the signed-in session, never from the
// request. Every read and write goes through scope checks here.

export const AGENCY_ROLES: Role[] = ["manager", "staff", "driver"];

export const n = (v: unknown): number => Number(v);
export const iso = (v: unknown): string | null => (v === null || v === undefined ? null : v instanceof Date ? v.toISOString() : String(v));

// Money columns are 32-bit integers (VND). Cap every amount typed in so a huge number gets a clear message
// instead of a database error. Sums are computed as 64-bit (see ledger.ts).
export const MAX_VND = 2_000_000_000;
export const vndText = (v: number) => `${v.toLocaleString("vi-VN")} ₫`;
// Weights are stored with 2 decimals: below 0.01 kg would become 0.
export const kgOk = (v: unknown, max = 10000) => typeof v === "number" && Number.isFinite(v) && Math.round(v * 100) >= 1 && v < max;
// Seal numbers are typed by hand on both ends: compare without case or spaces.
export const sealKey = (s: string) => s.toUpperCase().replace(/[\s.\-_/]+/g, "");

// Half of an emoji (a lone surrogate, e.g. left by the length cut) is dropped: the JSON audit detail refuses it.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
export function clean(v: unknown, max = 500): string {
  return typeof v === "string" ? v.trim().slice(0, max).replace(LONE_SURROGATE, "") : "";
}

const CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
export function randomCode(len: number): string {
  let s = "";
  for (let i = 0; i < len; i++) s += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return s;
}

export function staff(actor: Actor, roles: Role[]): StaffActor {
  const a = requireRole(actor, roles);
  if ((a.role === "manager" || a.role === "staff") && !a.agencyId) throw new ServiceError("Tài khoản chưa được gán đại lý.", "forbidden");
  return a;
}

// null = all agencies (system owner). Otherwise the one agency of the account.
export function agencyScope(a: StaffActor): number | null {
  if (a.role === "admin") return null;
  return a.agencyId ?? -1;
}

export function inScope(a: StaffActor, agencyId: number): boolean {
  const s = agencyScope(a);
  return s === null || s === agencyId;
}

export const NOT_FOUND = () => new ServiceError("Không tìm thấy hoặc bạn không có quyền xem.", "not_found");

// Notices created inside a transaction; external alerts and Web Push go out only after it commits.
const txNotices = new AsyncLocalStorage<Notice[]>();

async function deliverAlerts(list: OutboundAlert[]) {
  if (!list.length) return;
  if (!(process.env.ALERT_WEBHOOK_URL || process.env.TELEGRAM_BOT_TOKEN || process.env.RESEND_API_KEY)) return;
  try {
    const { dispatchExternalAlerts } = await import("./alerts");
    await dispatchExternalAlerts(list);
  } catch {
    /* best-effort external alert channel */
  }
}

// On Next.js / Vercel Serverless, register the task with `after()` so the runtime stays alive until it
// finishes; outside a Next request scope (tests/CLI) run it detached.
function later(task: () => Promise<void>) {
  void import("next/server")
    .then(({ after }) => {
      try {
        after(task);
      } catch {
        void task();
      }
    })
    .catch(() => {
      void task();
    });
}

export function flushOutboundAlerts(list: OutboundAlert[]) {
  if (!list.length) return;
  if (!(process.env.ALERT_WEBHOOK_URL || process.env.TELEGRAM_BOT_TOKEN || process.env.RESEND_API_KEY)) return;
  later(() => deliverAlerts(list));
}

// Unit 07: Web Push for the pushable kinds; push.ts never throws.
function flushPush(db: Queryable, list: Notice[]) {
  if (!list.length || !(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY && process.env.VAPID_SUBJECT)) return;
  later(async () => (await import("./push")).sendPush(db, list));
}

function dispatchNotices(db: Queryable, list: Notice[]) {
  flushOutboundAlerts(list.filter((x) => !x.skipExternal));
  flushPush(db, list);
}

// One transaction; notices created inside it are dispatched only after it commits.
export async function inTx<T>(db: Db, fn: (tx: Queryable) => Promise<T>): Promise<T> {
  const pending: Notice[] = [];
  const out = await txNotices.run(pending, () => db.transaction(fn));
  dispatchNotices(db, pending);
  return out;
}

// One transaction with its audit entry; failures are logged separately.
// External alerts and Web Push queued via notify() inside the transaction are dispatched ONLY after DB commit!
export async function run<T>(db: Db, actor: Actor, action: string, subject: string | null, fn: (tx: Queryable) => Promise<T>, detail: (r: T) => Record<string, unknown> = () => ({})): Promise<T> {
  db = asActor(db, actor);
  try {
    return await inTx(db, async (tx) => {
      const result = await fn(tx);
      await audit(tx, actor, action, subject, "success", detail(result));
      return result;
    });
  } catch (err) {
    if (err instanceof ServiceError) await audit(db, actor, action, subject, "failure", { reason: err.message });
    throw err;
  }
}

export type Notice = { agencyId?: number | null; userId?: number | null; kind: string; subject?: string | null; message: string; toEmail?: string | null; skipExternal?: boolean };

export async function notify(q: Queryable, n: Notice) {
  await notifyMany(q, [n]);
}

// One insert for many notifications (unit 02); external alerts still go out one per notification after commit.
export async function notifyMany(q: Queryable, list: Notice[]) {
  if (!list.length) return;
  await q.query(
    "insert into c_notifications (agency_id, user_id, kind, subject, message) select * from unnest($1::int[], $2::int[], $3::text[], $4::text[], $5::text[])",
    [list.map((x) => x.agencyId ?? null), list.map((x) => x.userId ?? null), list.map((x) => x.kind), list.map((x) => x.subject ?? null), list.map((x) => x.message)],
  );
  const buf = txNotices.getStore();
  if (buf) buf.push(...list);
  else dispatchNotices(q, list);
}

// Unit 06: tell the people working on orders (who created them, who is assigned) in the order's current
// agency, except whoever acted. Per-user rows, never sent to external channels.
export async function notifyOrderPeople(q: Queryable, codes: string[], except: (number | null)[], kind: string, message: (code: string) => string) {
  if (!codes.length) return;
  const { rows } = await q.query<{ code: string; user_id: number }>(
    `select distinct o.code, u.id as user_id from c_orders o join staff_users u on u.id in (o.created_by, o.assigned_user_id)
      where o.code = any($1::text[]) and u.active and u.role in ('staff','manager') and u.agency_id = o.agency_id and u.id <> all($2::int[])`,
    [codes, except.filter((x) => x !== null)],
  );
  await notifyMany(q, rows.map((r) => ({ userId: n(r.user_id), kind, subject: r.code, message: message(r.code), skipExternal: true })));
}

/* ------------------------------------------------------- offline replay */

export function parseClientAt(raw: string | undefined): string | null {
  if (!raw) return null;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return null;
  // Reject wildly future timestamps (>15 min clock skew) or ancient timestamps (>30 days)
  const diff = d.getTime() - Date.now();
  if (diff > 15 * 60_000 || diff < -30 * 86400_000) return null;
  return d.toISOString();
}

// Records a phone-made operation id inside the caller's transaction. False means this exact scan was already
// applied for this user, so the caller must do nothing (the first attempt committed; its reply was lost).
export async function claimClientOp(q: Queryable, userId: number, opId: string | undefined, action: string, clientAt?: string): Promise<boolean> {
  if (opId === undefined) return true;
  if (!/^[A-Za-z0-9-]{8,64}$/.test(opId)) throw new ServiceError("Mã lượt quét không hợp lệ.");
  // Unit 08: a phone's queued op ids start with "u<user id>-", so a queue left by another account on a shared
  // phone can never be applied under the account signed in now.
  const owner = /^u(\d+)-/.exec(opId);
  if (owner && Number(owner[1]) !== userId) throw new ServiceError("Thao tác này do tài khoản khác lưu trên máy, không gửi bằng tài khoản của bạn được.", "forbidden");
  const ts = parseClientAt(clientAt);
  const r = await q.query(
    "insert into c_client_ops (user_id, op_id, action, client_at) values ($1,$2,$3,$4) on conflict do nothing returning op_id",
    [userId, opId, action, ts],
  );
  if (r.rows.length) return true;
  // A real replay repeats the same action; the same id sent with another action would answer "done" for nothing.
  const prev = (await q.query<{ action: string }>("select action from c_client_ops where user_id = $1 and op_id = $2", [userId, opId])).rows[0];
  if (prev && prev.action !== action) throw new ServiceError("Mã lượt quét này đã dùng cho thao tác khác.");
  return false;
}

/* ------------------------------------------------------------- custody */

export type Holder = { kind: "customer" } | { kind: "user"; userId: number };

// Every change of holder also adds one row to c_custody_moves (append-only), so the full chain of hands
// can be shown when goods go missing. Writing the same holder again records nothing.
export type CustodyWhy = { reason: string; handoverId?: number | null; tripCode?: string | null };
export async function setCustody(q: Queryable, subject: string, holder: Holder, why: CustodyWhy = { reason: "other" }) {
  await setCustodyMany(q, [subject], holder, why);
}

// setCustody for many subjects in one statement (unit 02). The CTE reads the previous holders from the
// statement's snapshot, i.e. before the upsert below changes them.
export async function setCustodyMany(q: Queryable, subjects: string[], holder: Holder, why: CustodyWhy = { reason: "other" }) {
  if (!subjects.length) return;
  await q.query(
    `with s as (select distinct unnest($1::text[]) as subject),
     moves as (
       insert into c_custody_moves (subject, from_kind, from_user_id, to_kind, to_user_id, reason, handover_id, trip_code)
       select s.subject, c.holder_kind, c.holder_user_id, $2, $3::int, $4, $5::int, $6
         from s left join c_custody c on c.subject = s.subject
        where c.subject is null or c.holder_kind <> $2 or c.holder_user_id is distinct from $3::int
        order by s.subject
     )
     insert into c_custody (subject, holder_kind, holder_user_id, since) select subject, $2, $3::int, now() from s
     on conflict (subject) do update set holder_kind = excluded.holder_kind, holder_user_id = excluded.holder_user_id, since = now()`,
    [subjects, holder.kind, holder.kind === "user" ? holder.userId : null, why.reason, why.handoverId ?? null, why.tripCode ?? null],
  );
}

export async function custodyOf(q: Queryable, subject: string): Promise<{ kind: string; userId: number | null; name: string | null; agencyId: number | null } | null> {
  const { rows } = await q.query<{ holder_kind: string; holder_user_id: number | null; name: string | null; agency_id: number | null }>(
    "select c.holder_kind, c.holder_user_id, u.name, u.agency_id from c_custody c left join staff_users u on u.id = c.holder_user_id where c.subject = $1",
    [subject],
  );
  const r = rows[0];
  return r ? { kind: r.holder_kind, userId: r.holder_user_id === null ? null : n(r.holder_user_id), name: r.name, agencyId: r.agency_id === null ? null : n(r.agency_id) } : null;
}

/* ------------------------------------------------------------- loading */

export type COrderRow = Record<string, unknown> & { code: string; agency_id: number; status: string; version: number };

// Loads an order the actor may act on (agency staff: own agency only; owner: all).
export async function loadOrder(q: Queryable, a: StaffActor, code: string, forUpdate = false): Promise<COrderRow> {
  q = asActor(q, a);
  const { rows } = await q.query<COrderRow>(`select * from c_orders where code = $1${forUpdate ? " for update" : ""}`, [code.trim().toUpperCase()]);
  const o = rows[0];
  if (!o || !inScope(a, n(o.agency_id))) throw NOT_FOUND();
  return o;
}

// Refuses any move not in ORDER_FLOW (src/lib/c/orderFlow.ts), checked in the same UPDATE so it cannot race.
// Extra SQL parameters start at $4 ($3 is the list of statuses the move may start from).
export async function setOrderStatus(q: Queryable, code: string, status: string, extraSql = "", params: unknown[] = []) {
  await setOrdersStatus(q, [code], status, extraSql, params);
}

// The same move for many orders in one UPDATE (unit 02); $1 is the array of codes. If any order cannot move,
// the call fails with the setOrderStatus message for that order.
export async function setOrdersStatus(q: Queryable, codes: string[], status: string, extraSql = "", params: unknown[] = []) {
  if (!codes.length) return;
  const from = allowedFrom(status);
  const shifted = extraSql.replace(/\$(\d+)/g, (_, d: string) => `$${Number(d) >= 3 ? Number(d) + 1 : d}`);
  const r = await q.query<{ code: string }>(
    `update c_orders set status = $2, version = version + 1, updated_at = now()${shifted ? `, ${shifted}` : ""} where code = any($1::text[]) and status = any($3::text[]) returning code`,
    [codes, status, from, ...params],
  );
  const done = new Set(r.rows.map((x) => x.code));
  const code = codes.find((c) => !done.has(c));
  if (code !== undefined) {
    const cur = (await q.query<{ status: string }>("select status from c_orders where code = $1", [code])).rows[0]?.status ?? "?";
    throw new ServiceError(`Không chuyển được đơn ${code} từ "${cur}" sang "${status}".`, "conflict");
  }
}

// A picked-up order reaches the agency once every parcel that left the customer is held by the agency's
// warehouse (staff or manager of the order's agency). Parcels the customer never handed over have no holder:
// a manager approved that shortage (resolveBlock), and the check step settles the real count. Audit 21/11/2026:
// requiring ALL parcels left such an order stuck at picked_up for good. Returns true when it moved.
export async function receiveIfAllTakenInAgency(q: Queryable, code: string, picUserId?: number): Promise<boolean> {
  return (await receiveAllTakenInAgency(q, [code], picUserId)).has(code);
}

// receiveIfAllTakenInAgency for many orders: one read, one UPDATE per responsible account. Returns the codes that moved.
export async function receiveAllTakenInAgency(q: Queryable, codes: string[], picUserId?: number): Promise<Set<string>> {
  if (!codes.length) return new Set();
  const ready = (await q.query<{ code: string; status: string; taken: number; in_agency: number; holder: number | null }>(
    // Subjects built in a materialized step so the custody index is used under row security (see orderDetail).
    `with p as materialized (select order_code, 'parcel:' || code as subject from c_parcels where order_code = any($1::text[]))
     select o.code, o.status,
            count(c.subject)::int as taken,
            count(*) filter (where u.agency_id = o.agency_id and u.role in ('staff','manager'))::int as in_agency,
            min(u.id) filter (where u.agency_id = o.agency_id and u.role in ('staff','manager')) as holder
       from c_orders o join p on p.order_code = o.code
       left join c_custody c on c.subject = p.subject and c.holder_kind = 'user'
       left join staff_users u on u.id = c.holder_user_id
      where o.code = any($1::text[]) group by o.code, o.status, o.agency_id order by o.code`,
    [codes],
  )).rows.filter((r) => r.status === "picked_up" && n(r.taken) > 0 && n(r.in_agency) === n(r.taken));
  // The account that received the goods is responsible for the order (PIC).
  const byPic = new Map<number | null, string[]>();
  for (const r of ready) {
    const pic = picUserId ?? (r.holder === null ? null : n(r.holder));
    byPic.set(pic, [...(byPic.get(pic) ?? []), r.code]);
  }
  for (const [pic, list] of byPic) await setOrdersStatus(q, list, "received", "pic_user_id = coalesce($3::int, pic_user_id)", [pic]);
  return new Set(ready.map((r) => r.code));
}

// COD of an order is "settled" once the order is finished and every đồng collected has reached the customer
// (also when nothing was collected). The COD book lists unsettled orders plus recently settled ones, so it
// does not grow with all history. Call after anything that changes the order's COD or its final status.
export async function refreshCodSettled(q: Queryable, orderCode: string) {
  await q.query(
    `update c_orders o set cod_settled_at = case
        when o.status in ('delivered','refused','cancelled')
         and coalesce((select sum(amount_vnd) from c_ledger_cod l where l.order_code = o.code and l.stage = 'collected' and l.kind = 'cod'), 0)
           = coalesce((select sum(amount_vnd) from c_ledger_cod l where l.order_code = o.code and l.stage = 'paid_to_customer' and l.kind = 'cod'), 0)
        then coalesce(o.cod_settled_at, now()) else null end
      where o.code = $1 and (o.cod_vnd > 0 or exists (select 1 from c_ledger_cod x where x.order_code = o.code and x.kind = 'cod'))`,
    [orderCode],
  );
}

// Orders move to the next stage only when ALL their parcels/boxes did.
export async function refreshOrderBoxStatus(q: Queryable, orderCode: string) {
  await refreshOrdersBoxStatus(q, [orderCode]);
}

// refreshOrderBoxStatus for many orders: one read, then one UPDATE per target status (unit 02).
export async function refreshOrdersBoxStatus(q: Queryable, codes: string[]) {
  if (!codes.length) return;
  const rows = (await q.query<{ code: string; status: string; checked_parcels: number | null; box_status: string | null; parcels: number | null }>(
    `select o.code, o.status, o.checked_parcels, x.box_status, x.parcels
       from c_orders o left join pf_order_boxes($1::text[]) x on x.order_code = o.code
      where o.code = any($1::text[]) order by o.code`, // all boxes of the order, not only those the actor's RLS shows (migration 029)
    [codes],
  )).rows;
  const moves = new Map<string, string[]>();
  for (const code of new Set(rows.map((r) => r.code))) {
    const mine = rows.filter((r) => r.code === code);
    const o = mine[0];
    if (!["checked", "boxed", "in_trip", "handed"].includes(o.status)) continue;
    const boxes = mine.filter((r) => r.box_status !== null);
    const total = boxes.reduce((s, b) => s + n(b.parcels), 0);
    const all = (st: string[]) => boxes.length > 0 && total === n(o.checked_parcels) && boxes.every((b) => st.includes(String(b.box_status)));
    let next = "checked";
    if (all(["handed"])) next = "handed";
    else if (all(["in_trip", "handed"])) next = "in_trip";
    else if (total === n(o.checked_parcels) && total > 0) next = "boxed";
    if (next !== o.status) moves.set(next, [...(moves.get(next) ?? []), code]);
  }
  for (const [next, list] of moves) await setOrdersStatus(q, list, next);
}

/* --------------------------------------------------- driver scope (unit 05) */

// A driver sees only the work in their hands now: pickups of their agency (loadOrder checks the agency) and the
// trip they drive. Computed from state on every read, so access ends by itself when their part is handed over
// and confirmed (Q4: history only through the owner). Callers return NOT_FOUND when these say no.

// SQL condition on c_orders aliased `o`; `param` holds the driver's user id.
export function driverSeesSql(param: string): string {
  // Starts from what the driver holds (c_custody_holder_idx) and never reads c_parcels: a parcel code is always
  // "<order code>-P<n>" (parcelCode in src/lib/c/labels.ts), so the order code comes from the custody subject.
  // Reading c_parcels here made PostgreSQL run that table's row-security check on every parcel in the database
  // (about 0.4 ms each for a driver): with 150,000 parcels the driver's dashboard never finished and held the
  // few database connections for everyone else (load test on Docker, 17/12/2026).
  return `((o.status = 'declared' and o.send_mode = 'pickup' and o.quote_confirmed_at is not null) or o.code in (select regexp_replace(substr(c.subject, 8), '-P[0-9]+$', '') from c_custody c where c.holder_kind = 'user' and c.holder_user_id = ${param} and c.subject like 'parcel:%'))`;
}

export async function driverCanSeeOrder(q: Queryable, a: StaffActor, o: Record<string, unknown>): Promise<boolean> {
  q = asActor(q, a);
  if (a.role !== "driver") return true;
  if (o.status === "declared" && o.send_mode === "pickup" && o.quote_confirmed_at !== null && o.quote_confirmed_at !== undefined) return true;
  const held = await q.query(
    `select 1 from c_parcels p join c_custody c on c.subject = 'parcel:' || p.code
     where p.order_code = $1 and c.holder_kind = 'user' and c.holder_user_id = $2 limit 1`,
    [String(o.code), a.id],
  );
  return held.rows.length > 0;
}

// Box: held by the driver, or not yet handed on a loading trip they drive, or on a pending handover they are party to.
export async function driverCanSeeBox(q: Queryable, driverId: number, b: Record<string, unknown>): Promise<boolean> {
  if (b.trip_code && b.status !== "handed") {
    const onLoadingTrip = await q.query("select 1 from c_trips where code = $1 and driver_id = $2 and status = 'loading' limit 1", [b.trip_code, driverId]);
    if (onLoadingTrip.rows.length > 0) return true;
  }
  const c = await custodyOf(q, `box:${String(b.code)}`);
  if (c && c.kind === "user" && c.userId === driverId) return true;
  const pendingHo = await q.query(
    `select 1 from c_handover_items i join c_handovers h on h.id = i.handover_id
     where i.subject = $1 and h.status = 'pending' and (h.to_user_id = $2 or h.from_user_id = $2) limit 1`,
    [`box:${String(b.code)}`, driverId],
  );
  return pendingHo.rows.length > 0;
}

// Master bag: same rule as a box (a pending handover lists the bag's boxes, not the bag).
export async function driverCanSeeBag(q: Queryable, driverId: number, bag: Record<string, unknown>): Promise<boolean> {
  if (bag.trip_code && bag.status !== "handed") {
    const onActiveTrip = await q.query("select 1 from c_trips where code = $1 and driver_id = $2 and status = 'loading' limit 1", [bag.trip_code, driverId]);
    if (onActiveTrip.rows.length > 0) return true;
  }
  const c = await custodyOf(q, `bag:${String(bag.code)}`);
  if (c && c.kind === "user" && c.userId === driverId) return true;
  const onPendingHo = await q.query(
    `select 1 from c_handover_items i
     join c_handovers h on h.id = i.handover_id
     join c_boxes b on i.subject = 'box:' || b.code
     where b.bag_code = $1 and h.status = 'pending' and (h.to_user_id = $2 or h.from_user_id = $2)
     limit 1`,
    [String(bag.code), driverId],
  );
  return onPendingHo.rows.length > 0;
}
