import { C_STATUS, type CStatus } from "@/lib/c/labels";
import { normalizeOrderCode, isValidOrderCode } from "@/lib/orderCode";
import { ServiceError, type Actor, type StaffActor } from "../audit";
import { hashPassword } from "../crypto";
import { EMAIL_TAKEN } from "../auth";
import { cached } from "../cache";
import { asActor, getSettings, num, type Db, type Queryable } from "../db";
import { agencyScope, clean, driverCanSeeOrder, driverSeesSql, iso, n, run, staff } from "./core";
import { staffSeesRow, staffSeesSql } from "./assign";

/* -------------------------------------------------------- notifications */

function notifWhere(a: StaffActor): { sql: string; args: unknown[] } {
  if (a.role === "admin") return { sql: "true", args: [] };
  if (a.role === "manager") return { sql: "(agency_id = $1 or user_id = $2)", args: [a.agencyId, a.id] };
  if (a.role === "staff") return { sql: "(user_id = $2 or (agency_id = $1 and kind = 'handover'))", args: [a.agencyId, a.id] };
  return { sql: "user_id = $1", args: [a.id] };
}

export async function notifications(q: Queryable, actor: Actor, limit = 30) {
  q = asActor(q, actor);
  const a = staff(actor, ["admin", "manager", "staff", "driver", "partner"]);
  const w = notifWhere(a);
  const [{ rows }, count] = await Promise.all([
    q.query<Record<string, unknown>>(`select id, kind, subject, message, created_at, read_at from c_notifications where ${w.sql} order by id desc limit ${Number(limit)}`, w.args),
    q.query<{ c: number }>(`select count(*)::int as c from c_notifications where ${w.sql} and read_at is null`, w.args),
  ]);
  const unread = n(count.rows[0].c);
  return { unread, items: rows.map((r) => ({ id: n(r.id), kind: String(r.kind), subject: (r.subject as string) ?? null, message: String(r.message), at: iso(r.created_at)!, read: r.read_at !== null })) };
}

export async function markNotificationsRead(db: Db, actor: Actor) {
  db = asActor(db, actor);
  const a = staff(actor, ["admin", "manager", "staff", "driver", "partner"]);
  const w = notifWhere(a);
  await db.query(`update c_notifications set read_at = now() where ${w.sql} and read_at is null`, w.args);
}

/* ---------------------------------------------------------------- SLA */

// Items standing still longer than the limit for their state (plan G8.7). Limits are settings.
export async function slaAlerts(q: Queryable, actor: Actor) {
  q = asActor(q, actor);
  const a = staff(actor, ["admin", "manager", "staff"]);
  const s = await getSettings(q);
  const scope = agencyScope(a);
  const ag = scope !== null ? `and o.agency_id = ${Number(scope)}` : "";
  const staffFilter = a.role === "staff" ? `and ${staffSeesSql(String(Number(a.id)))}` : "";
  const rules: [CStatus, string][] = [
    ["draft", "c_sla_declare_hours"],
    ["declared", "c_sla_pickup_hours"],
    ["picked_up", "c_sla_pickup_hours"],
    ["received", "c_sla_check_hours"],
    ["checking", "c_sla_check_hours"],
    ["blocked", "c_sla_blocked_hours"],
    ["checked", "c_sla_boxed_hours"],
    ["boxed", "c_sla_boxed_hours"],
    ["in_trip", "c_sla_transit_hours"],
    ["handed", "c_sla_transit_hours"],
  ];
  const out: { kind: string; subject: string; text: string; since: string }[] = [];
  const limits = rules.map(([status, key]) => [status, num(s, key)] as const).filter(([, hours]) => hours > 0);
  const mins = num(s, "c_sla_handover_minutes");
  // One statement for every status (each with its own limit, at most 50 per status) instead of one per status:
  // against a far database every round trip costs ~100 ms.
  const [late, hs] = await Promise.all([
    limits.length
      ? q.query<{ code: string; status: CStatus; hours: number; updated_at: unknown }>(
          `select code, status, hours, updated_at from (
             select o.code, o.status, l.hours, o.updated_at, row_number() over (partition by o.status order by o.updated_at) as k
             from c_orders o join unnest($1::text[], $2::int[]) as l(status, hours) on l.status = o.status
             where o.ellie_handed_at is null and o.erased_at is null and o.updated_at < now() - make_interval(hours => l.hours) ${ag} ${staffFilter}
           ) x where k <= 50 order by array_position($1::text[], status), updated_at`,
          [limits.map(([st]) => st), limits.map(([, h]) => h)],
        )
      : Promise.resolve({ rows: [] as { code: string; status: CStatus; hours: number; updated_at: unknown }[] }),
    q.query<{ id: number; created_at: unknown }>(
      `select id, created_at from c_handovers where status = 'pending' and created_at < now() - ($1 || ' minutes')::interval ${scope !== null ? `and agency_id = ${Number(scope)}` : ""} order by created_at limit 50`,
      [String(mins)],
    ),
  ]);
  for (const r of late.rows) out.push({ kind: r.status, subject: r.code, text: `${C_STATUS[r.status].vi} quá ${n(r.hours)} giờ`, since: iso(r.updated_at)! });
  for (const h of hs.rows) out.push({ kind: "handover", subject: `HO:${n(h.id)}`, text: `Bàn giao #${n(h.id)} chờ xác nhận quá ${mins} phút (chưa tính là đã bàn giao)`, since: iso(h.created_at)! });
  return out;
}

export async function statusCounts(q: Queryable, actor: Actor) {
  q = asActor(q, actor);
  const a = staff(actor, ["admin", "manager", "staff", "driver"]);
  const scope = agencyScope(a);
  const args: unknown[] = [];
  const where: string[] = [];
  if (scope !== null) { args.push(scope); where.push(`o.agency_id = $${args.length}`); }
  if (a.role === "staff") { args.push(a.id); where.push(staffSeesSql(`$${args.length}`)); }
  if (a.role === "driver") { args.push(a.id); where.push(driverSeesSql(`$${args.length}`)); }
  const { rows } = await q.query<{ status: string; c: number }>(
    `select o.status, count(*)::int as c from c_orders o ${where.length ? `where ${where.join(" and ")}` : ""} group by o.status`, args,
  );
  return Object.fromEntries(rows.map((r) => [r.status, n(r.c)])) as Partial<Record<CStatus, number>>;
}

export async function boxStatusCounts(q: Queryable, actor: Actor) {
  q = asActor(q, actor);
  const a = staff(actor, ["admin", "manager", "staff"]);
  const scope = agencyScope(a);
  const { rows } = await q.query<{ status: string; c: number }>(
    `select status, count(*)::int as c from c_boxes ${scope !== null ? "where agency_id = $1" : ""} group by status`,
    scope !== null ? [scope] : [],
  );
  return Object.fromEntries(rows.map((r) => [r.status, n(r.c)])) as Record<string, number>;
}

/* ------------------------------------------------------- scan resolver */

// One scanner for everything: parcel, order, box (internal or external), handover QR, customer pickup QR.
// Unit 03: a pickup QR's PIN comes back beside the link, never inside it (the client keeps it in sessionStorage).
export async function resolveScan(q: Queryable, actor: Actor, raw: string): Promise<{ href: string; pin?: string }> {
  q = asActor(q, actor);
  const a = staff(actor, ["admin", "manager", "staff", "driver"]);
  const v = raw.trim().toUpperCase();
  if (v.startsWith("PK:")) {
    const [, code, pin] = v.split(":");
    return { href: `/ops/pickup/${encodeURIComponent(code)}`, pin: pin ?? "" };
  }
  if (v.startsWith("HO:")) return { href: `/ops/handovers/${Number(v.slice(3))}` };
  if (/^BG-\d{2,3}-[2-9A-HJ-NP-Z]{6}$/.test(v) || /^M[2-9A-Z]{9}$/.test(v)) return { href: `/ops/bags/${encodeURIComponent(v)}` };
  if (/^\d{2,3}-[2-9A-HJ-NP-Z]{8}$/.test(v) || /^\d{2,3}-\d{6}$/.test(v) || /^X[2-9A-Z]{9}$/.test(v)) return { href: `/ops/boxes/${encodeURIComponent(v)}` };
  const order = normalizeOrderCode(v).replace(/-P\d+$/, "");
  if (isValidOrderCode(order)) {
    const scope = agencyScope(a);
    const o = (await q.query<Record<string, unknown>>(
      "select code, agency_id, status, send_mode, quote_confirmed_at, assigned_user_id, pic_user_id, created_by from c_orders where code = $1",
      [order],
    )).rows[0];
    if (o && (scope === null || scope === n(o.agency_id)) && staffSeesRow(a, o) && (await driverCanSeeOrder(q, a, o))) {
      return { href: `/ops/orders/${order}` };
    }
  }
  throw new ServiceError("Không nhận ra mã này, hoặc mã không thuộc đại lý của bạn.");
}

/* ----------------------------------------------- agencies & accounts */

// Unit 04: agencies and routes come from the in-process cache (src/server/cache.ts); no personal data in them.
export async function listAgencies(q: Queryable) {
  return cached(q, "agencies", async (c) => (await c.query<{ id: number; code: string; name: string; active: boolean }>("select id, code, name, active from agencies order by code")).rows.map((r) => ({ id: n(r.id), code: r.code, name: r.name, active: r.active })));
}

/** Every route, active or not (an order keeps its route after the route is switched off). */
export async function allRoutes(q: Queryable) {
  return cached(q, "routes", async (c) => (await c.query<{ id: number; code: string; name: string; divisor: number; rate_per_kg_vnd: number; rate_is_sample: boolean; kind: string; active: boolean }>("select * from routes order by code")).rows.map((r) => ({ id: n(r.id), code: r.code, name: r.name, divisor: n(r.divisor), ratePerKgVnd: n(r.rate_per_kg_vnd), rateIsSample: r.rate_is_sample, international: r.kind === "international", active: r.active })));
}

export async function listRoutes(q: Queryable) {
  return (await allRoutes(q)).filter((r) => r.active);
}

export async function createAgency(db: Db, actor: Actor, input: { code: string; name: string }) {
  db = asActor(db, actor);
  const a = staff(actor, ["admin"]);
  const code = clean(input.code, 3);
  const name = clean(input.name, 120);
  if (!/^\d{2,3}$/.test(code) || !name) throw new ServiceError("Mã đại lý gồm 2–3 chữ số (VD: 01, 02, 105), và cần tên.");
  return run(db, a, "c.agency.created", null, async (tx) => {
    if ((await tx.query("select 1 from agencies where code = $1", [code])).rows.length) throw new ServiceError("Mã đại lý đã có.");
    await tx.query("insert into agencies (code, name) values ($1,$2)", [code, name]);
    return { code };
  }, (r) => r);
}

export async function createAccount(db: Db, actor: Actor, input: { email: string; name: string; role: string; agencyId: number | null; password: string }) {
  db = asActor(db, actor);
  const a = staff(actor, ["admin", "manager"]);
  // An agency manager adds staff / drivers to their own agency only (H3.5); the agency sent is ignored.
  if (a.role === "manager") {
    if (!["staff", "driver"].includes(input.role)) throw new ServiceError("Quản lý đại lý chỉ thêm được nhân viên kho hoặc tài xế.");
    input = { ...input, agencyId: a.agencyId ?? null };
  }
  const email = clean(input.email, 120).toLowerCase();
  const name = clean(input.name, 120);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !name) throw new ServiceError("Nhập họ tên và email hợp lệ.");
  if (!["manager", "staff", "driver", "partner", "admin"].includes(input.role)) throw new ServiceError("Vai trò không hợp lệ.");
  if (["manager", "staff"].includes(input.role) && !input.agencyId) throw new ServiceError("Quản lý và nhân viên kho phải thuộc một đại lý.");
  if (input.password.length < 10) throw new ServiceError("Mật khẩu cần ít nhất 10 ký tự.");
  const agencyId = ["admin", "partner"].includes(input.role) ? null : input.agencyId;
  return run(db, a, "c.account.created", null, async (tx) => {
    if ((await tx.query("select 1 from staff_users where email = $1", [email])).rows.length) throw new ServiceError(EMAIL_TAKEN);
    await tx.query("insert into staff_users (email, name, role, password_hash, agency_id) values ($1,$2,$3,$4,$5)", [email, name, input.role, await hashPassword(input.password), agencyId]);
    return { email, role: input.role };
  }, (r) => r);
}

export async function listAccounts(q: Queryable, actor: Actor) {
  q = asActor(q, actor);
  const me = staff(actor, ["admin", "manager"]);
  const scope = me.role === "admin" ? null : me.agencyId;
  return (await q.query<{ id: number; email: string; name: string; role: string; active: boolean; code: string | null }>(
    `select u.id, u.email, u.name, u.role, u.active, a.code from staff_users u left join agencies a on a.id = u.agency_id
     ${scope === null ? "" : "where u.agency_id = $1"} order by a.code nulls first, u.role, u.name`,
    scope === null ? [] : [scope],
  )).rows.map((u) => ({ id: n(u.id), email: u.email, name: u.name, role: u.role, active: u.active, agencyCode: u.code }));
}
