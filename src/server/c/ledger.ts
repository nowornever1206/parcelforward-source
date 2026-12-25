import { ServiceError, type Actor } from "../audit";
import { getSettings, num, type Db, type Queryable, asActor } from "../db";
import { MAX_VND, NOT_FOUND, agencyScope, claimClientOp, clean, inScope, iso, n, refreshCodSettled, run, staff, vndText } from "./core";

// Three separate ledgers, all append-only:
//  1. agency ↔ customer (c_ledger_customer, per order, see orders.ts)
//  2. owner ↔ agency   (c_ledger_agency: freight posted when boxes load onto a trip, minus payments)
//  3. cash on delivery (c_ledger_cod: collected → remitted to owner → paid to agency → paid to customer)
//     Receiver-pays freight travels on the same book with kind 'freight' (plan Q20): collected → remitted to
//     owner → paid to agency, where it becomes the customer's freight payment (ledger 1). It never goes to the
//     sender.

export const AGENCY_ENTRIES = 50;
export async function agencyLedger(q: Queryable, actor: Actor, agencyId?: number) {
  q = asActor(q, actor);
  const a = staff(actor, ["admin", "manager"]);
  const scope = agencyScope(a);
  const agencies = (await q.query<{ id: number; code: string; name: string }>(
    `select id, code, name from agencies ${scope !== null ? "where id = $1" : agencyId ? "where id = $1" : ""} order by code`,
    scope !== null ? [scope] : agencyId ? [agencyId] : [],
  )).rows;
  if (!agencies.length) return [];
  const ids = agencies.map((ag) => n(ag.id));
  // SWE optimization (EGM #12): 2 batch queries instead of 2*N per-agency queries.
  const balances = new Map<number, number>();
  for (const r of (await q.query<{ agency_id: number; t: string }>(
    "select agency_id, coalesce(sum(amount_vnd),0)::bigint as t from c_ledger_agency where agency_id = any($1::int[]) group by agency_id",
    [ids],
  )).rows) {
    balances.set(n(r.agency_id), n(r.t));
  }
  const entriesByAgency = new Map<number, { id: number; kind: string; amountVnd: number; tripCode: string | null; boxCode: string | null; note: string | null; at: string }[]>();
  for (const e of (await q.query<Record<string, unknown>>(
    `select * from (
       select *, row_number() over (partition by agency_id order by id desc) as rn
       from c_ledger_agency
       where agency_id = any($1::int[])
     ) x
     where rn <= $2
     order by agency_id, id`,
    [ids, AGENCY_ENTRIES],
  )).rows) {
    const aid = n(e.agency_id);
    const list = entriesByAgency.get(aid) ?? [];
    list.push({
      id: n(e.id), kind: String(e.kind), amountVnd: n(e.amount_vnd),
      tripCode: (e.trip_code as string) ?? null, boxCode: (e.box_code as string) ?? null,
      note: (e.note as string) ?? null, at: iso(e.created_at)!,
    });
    entriesByAgency.set(aid, list);
  }
  return agencies.map((ag) => ({
    agencyId: n(ag.id),
    agencyCode: ag.code,
    agencyName: ag.name,
    balanceVnd: balances.get(n(ag.id)) ?? 0,
    entries: entriesByAgency.get(n(ag.id)) ?? [],
  }));
}

// Owner records money received from an agency (payment) or a correction (adjustment, needs a reason).
// opId: these ledgers cannot be edited or deleted, so a retried button press must not write twice
// (security review 20/11/2026).
export async function recordAgencyEntry(db: Db, actor: Actor, input: { agencyId: number; kind: "payment" | "adjustment"; amountVnd: number; note: string }, opId?: string) {
  db = asActor(db, actor);
  const a = staff(actor, ["admin"]);
  const note = clean(input.note);
  if (!Number.isInteger(input.amountVnd) || input.amountVnd === 0 || Math.abs(input.amountVnd) > MAX_VND) throw new ServiceError(`Số tiền phải là số nguyên khác 0, tối đa ${vndText(MAX_VND)}.`);
  if (input.kind === "payment" && input.amountVnd < 0) throw new ServiceError("Khoản đại lý trả phải lớn hơn 0.");
  if (input.kind === "adjustment" && !note) throw new ServiceError("Điều chỉnh cần lý do.");
  const amount = input.kind === "payment" ? -input.amountVnd : input.amountVnd;
  return run(db, a, `c.ledger.agency_${input.kind}`, null, async (tx) => {
    if (!(await tx.query("select 1 from agencies where id = $1", [input.agencyId])).rows.length) throw NOT_FOUND();
    if (!(await claimClientOp(tx, a.id, opId, "ledger_agency"))) return { agencyId: input.agencyId, amount, replayed: true };
    await tx.query("insert into c_ledger_agency (agency_id, kind, amount_vnd, note, recorded_by) values ($1,$2,$3,$4,$5)", [input.agencyId, input.kind, amount, note || null, a.id]);
    return { agencyId: input.agencyId, amount, replayed: false };
  }, (r) => r);
}

const PREV: Record<string, string> = { remitted_to_owner: "collected", paid_to_agency: "remitted_to_owner", paid_to_customer: "paid_to_agency" };

// Each hop may move at most what the previous hop holds, so money can never appear or disappear.
export type CodKind = "cod" | "freight";
export const FREIGHT_VIA_PARTNER = "Người nhận trả cước (qua trung chuyển)";

export async function recordCod(db: Db, actor: Actor, input: { orderCode: string; stage: "remitted_to_owner" | "paid_to_agency" | "paid_to_customer"; amountVnd: number; note?: string; kind?: CodKind }, opId?: string) {
  db = asActor(db, actor);
  const kind: CodKind = input.kind === "freight" ? "freight" : "cod";
  const a = staff(actor, input.stage === "paid_to_customer" ? ["manager", "admin"] : ["admin"]);
  if (!Object.hasOwn(PREV, input.stage)) throw new ServiceError("Chặng không hợp lệ.");
  if (kind === "freight" && input.stage === "paid_to_customer") throw new ServiceError("Cước người nhận trả là tiền của đại lý, không trả cho khách gửi.");
  if (!Number.isInteger(input.amountVnd) || input.amountVnd <= 0 || input.amountVnd > MAX_VND) throw new ServiceError(`Số tiền phải là số nguyên lớn hơn 0, tối đa ${vndText(MAX_VND)}.`);
  return run(db, a, kind === "freight" ? `c.freight.${input.stage}` : `c.cod.${input.stage}`, input.orderCode, async (tx) => {
    const o = (await tx.query<{ agency_id: number }>("select agency_id from c_orders where code = $1 for update", [input.orderCode])).rows[0];
    if (!o || !inScope(a, n(o.agency_id))) throw NOT_FOUND();
    if (!(await claimClientOp(tx, a.id, opId, `${kind}_${input.stage}`))) return { stage: input.stage, amount: input.amountVnd, replayed: true };
    const sums = (await tx.query<{ stage: string; t: number }>("select stage, sum(amount_vnd)::bigint as t from c_ledger_cod where order_code = $1 and kind = $2 group by stage", [input.orderCode, kind])).rows;
    const sum = (s: string) => n(sums.find((x) => x.stage === s)?.t ?? 0);
    const available = sum(PREV[input.stage]) - sum(input.stage);
    if (input.amountVnd > available) throw new ServiceError(`Chỉ còn ${available.toLocaleString("vi-VN")} ₫ ở chặng trước để chuyển.`);
    await tx.query("insert into c_ledger_cod (order_code, stage, amount_vnd, note, recorded_by, kind) values ($1,$2,$3,$4,$5,$6)", [input.orderCode, input.stage, input.amountVnd, clean(input.note ?? "") || null, a.id, kind]);
    // Freight reaching the agency is the customer's freight paid: it lowers what the customer still owes.
    if (kind === "freight" && input.stage === "paid_to_agency") {
      await tx.query("insert into c_ledger_customer (order_code, agency_id, amount_vnd, method, note, recorded_by) values ($1,$2,$3,$4,$5,$6)", [
        input.orderCode, n(o.agency_id), input.amountVnd, FREIGHT_VIA_PARTNER, clean(input.note ?? "") || null, a.id,
      ]);
    }
    await refreshCodSettled(tx, input.orderCode);
    return { stage: input.stage, amount: input.amountVnd, replayed: false };
  }, (r) => r);
}

// "Where is the COD money right now", per order: EVERY order whose COD is still moving (however old: an unpaid
// one must stay in sight), plus the COD_SETTLED_RECENT most recently settled ones for reference. Not all history:
// that list only grew (3.4 s at 100,000 orders, measured 20/11/2026).
export const COD_SETTLED_RECENT = 200;
export async function codBook(q: Queryable, actor: Actor, recentSettled: number = COD_SETTLED_RECENT) {
  q = asActor(q, actor);
  const a = staff(actor, ["admin", "manager"]);
  const scope = agencyScope(a);
  const s = await getSettings(q);
  const { rows } = await q.query<Record<string, unknown>>(
    `select o.code, o.cod_vnd, o.status, a.code as agency_code, o.delivered_at,
       coalesce(sum(l.amount_vnd) filter (where l.stage = 'collected'),0)::bigint as collected,
       coalesce(sum(l.amount_vnd) filter (where l.stage = 'remitted_to_owner'),0)::bigint as remitted,
       coalesce(sum(l.amount_vnd) filter (where l.stage = 'paid_to_agency'),0)::bigint as to_agency,
       coalesce(sum(l.amount_vnd) filter (where l.stage = 'paid_to_customer'),0)::bigint as to_customer,
       min(l.created_at) filter (where l.stage = 'collected') as collected_at
     from c_orders o join agencies a on a.id = o.agency_id left join c_ledger_cod l on l.order_code = o.code and l.kind = 'cod'
     where (o.cod_vnd > 0 or exists (select 1 from c_ledger_cod x where x.order_code = o.code and x.kind = 'cod')) ${scope !== null ? "and o.agency_id = $1" : ""}
       and (o.cod_settled_at is null or o.code in (
         select s.code from c_orders s where s.cod_settled_at is not null ${scope !== null ? "and s.agency_id = $1" : ""}
          order by s.cod_settled_at desc limit ${Math.max(0, Math.floor(recentSettled))}))
     group by o.code, o.cod_vnd, o.status, a.code, o.delivered_at order by o.code`,
    scope !== null ? [scope] : [],
  );
  const overdueMs = num(s, "c_sla_cod_days") * 86400000;
  return rows.map((r) => {
    const collected = n(r.collected), remitted = n(r.remitted), toAgency = n(r.to_agency), toCustomer = n(r.to_customer);
    const collectedAt = iso(r.collected_at);
    return {
      code: String(r.code), agencyCode: String(r.agency_code), status: String(r.status), codVnd: n(r.cod_vnd),
      collected, atPartner: collected - remitted, atOwner: remitted - toAgency, atAgency: toAgency - toCustomer, paidToCustomer: toCustomer,
      overdue: collected - remitted > 0 && collectedAt !== null && Date.now() - new Date(collectedAt).getTime() > overdueMs,
    };
  });
}

// Receiver-pays freight collected by the partner: every order whose freight has not fully reached the agency yet,
// then the most recent finished ones.
export async function freightBook(q: Queryable, actor: Actor, recent: number = COD_SETTLED_RECENT) {
  q = asActor(q, actor);
  const a = staff(actor, ["admin", "manager"]);
  const scope = agencyScope(a);
  const { rows } = await q.query<Record<string, unknown>>(
    `select * from (
       select o.code, o.fee_vnd, a.code as agency_code,
         coalesce(sum(l.amount_vnd) filter (where l.stage = 'collected'),0)::bigint as collected,
         coalesce(sum(l.amount_vnd) filter (where l.stage = 'remitted_to_owner'),0)::bigint as remitted,
         coalesce(sum(l.amount_vnd) filter (where l.stage = 'paid_to_agency'),0)::bigint as to_agency,
         max(l.created_at) as last_at
       from c_ledger_cod l join c_orders o on o.code = l.order_code join agencies a on a.id = o.agency_id
       where l.kind = 'freight' ${scope !== null ? "and o.agency_id = $1" : ""}
       group by o.code, o.fee_vnd, a.code) f
     order by (f.collected > f.to_agency) desc, f.last_at desc`,
    scope !== null ? [scope] : [],
  );
  const open = rows.filter((r) => n(r.collected) > n(r.to_agency));
  const done = rows.filter((r) => n(r.collected) <= n(r.to_agency)).slice(0, Math.max(0, Math.floor(recent)));
  return [...open, ...done].map((r) => {
    const collected = n(r.collected), remitted = n(r.remitted), toAgency = n(r.to_agency);
    return { code: String(r.code), agencyCode: String(r.agency_code), feeVnd: r.fee_vnd === null ? 0 : n(r.fee_vnd), collected, atPartner: collected - remitted, atOwner: remitted - toAgency, toAgency };
  });
}

// Period report per agency; also used for the CSV export.
// Days are Vietnam days: an order made at 06:00 on the 21st belongs to the 21st (cutting by UTC put it on the
// 20th). The range is [from 00:00, to+1 00:00) in Asia/Ho_Chi_Minh, written so the indexes are used.
export function isValidIsoDate(raw: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return false;
  const [y, m, d] = raw.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() + 1 === m && dt.getUTCDate() === d;
}

export function validateDateRange(from: string, to: string, maxDays?: number): void {
  if (!isValidIsoDate(from) || !isValidIsoDate(to)) {
    throw new ServiceError("Chọn khoảng ngày hợp lệ (YYYY-MM-DD).");
  }
  const d1 = Date.parse(`${from}T00:00:00Z`);
  const d2 = Date.parse(`${to}T00:00:00Z`);
  if (d2 < d1) throw new ServiceError("Ngày kết thúc không được nhỏ hơn ngày bắt đầu.");
  if (maxDays !== undefined) {
    const days = Math.floor((d2 - d1) / 86400_000) + 1;
    if (days > maxDays) throw new ServiceError(`Khoảng ngày báo cáo tối đa ${maxDays} ngày. Hãy chia nhỏ khoảng thời gian.`);
  }
}

export async function periodReport(q: Queryable, actor: Actor, from: string, to: string) {
  q = asActor(q, actor);
  const a = staff(actor, ["admin", "manager"]);
  const scope = agencyScope(a);
  validateDateRange(from, to);
  const args: unknown[] = [from, to];
  const { rows } = await q.query<Record<string, unknown>>(
    `select a.id, a.code, a.name,
      (select count(*)::int from c_orders o where o.agency_id = a.id and o.created_at >= ($1::date::timestamp at time zone 'Asia/Ho_Chi_Minh') and o.created_at < (($2::date + 1)::timestamp at time zone 'Asia/Ho_Chi_Minh')) as orders_created,
      (select count(*)::int from c_orders o where o.agency_id = a.id and o.delivered_at >= ($1::date::timestamp at time zone 'Asia/Ho_Chi_Minh') and o.delivered_at < (($2::date + 1)::timestamp at time zone 'Asia/Ho_Chi_Minh')) as orders_delivered,
      (select count(*)::int from c_boxes b where b.agency_id = a.id and b.sealed_at >= ($1::date::timestamp at time zone 'Asia/Ho_Chi_Minh') and b.sealed_at < (($2::date + 1)::timestamp at time zone 'Asia/Ho_Chi_Minh')) as boxes_sealed,
      (select coalesce(sum(amount_vnd),0)::bigint from c_ledger_agency l where l.agency_id = a.id and l.kind = 'freight' and l.created_at >= ($1::date::timestamp at time zone 'Asia/Ho_Chi_Minh') and l.created_at < (($2::date + 1)::timestamp at time zone 'Asia/Ho_Chi_Minh')) as freight,
      (select coalesce(-sum(amount_vnd),0)::bigint from c_ledger_agency l where l.agency_id = a.id and l.kind = 'payment' and l.created_at >= ($1::date::timestamp at time zone 'Asia/Ho_Chi_Minh') and l.created_at < (($2::date + 1)::timestamp at time zone 'Asia/Ho_Chi_Minh')) as paid,
      (select coalesce(sum(amount_vnd),0)::bigint from c_ledger_agency l where l.agency_id = a.id) as balance,
      (select coalesce(sum(l.amount_vnd),0)::bigint from c_ledger_cod l join c_orders o on o.code = l.order_code where o.agency_id = a.id and l.stage = 'collected' and l.kind = 'cod' and l.created_at >= ($1::date::timestamp at time zone 'Asia/Ho_Chi_Minh') and l.created_at < (($2::date + 1)::timestamp at time zone 'Asia/Ho_Chi_Minh')) as cod_collected,
      (select coalesce(sum(l.amount_vnd),0)::bigint from c_ledger_cod l join c_orders o on o.code = l.order_code where o.agency_id = a.id and l.stage = 'paid_to_customer' and l.kind = 'cod' and l.created_at >= ($1::date::timestamp at time zone 'Asia/Ho_Chi_Minh') and l.created_at < (($2::date + 1)::timestamp at time zone 'Asia/Ho_Chi_Minh')) as cod_paid
     from agencies a ${scope !== null ? "where a.id = $3" : ""} order by a.code`,
    scope !== null ? [...args, scope] : args,
  );
  return rows.map((r) => ({
    agencyCode: String(r.code), agencyName: String(r.name), ordersCreated: n(r.orders_created), ordersDelivered: n(r.orders_delivered), boxesSealed: n(r.boxes_sealed),
    freightVnd: n(r.freight), paidVnd: n(r.paid), balanceVnd: n(r.balance), codCollectedVnd: n(r.cod_collected), codPaidVnd: n(r.cod_paid),
  }));
}

// Unit 09: one agency's statement for [from, to] in Vietnam days. Opening = every row before the period;
// closing = opening + the period's rows, so it always equals the sum of c_ledger_agency up to the period end.
// Owner: any agency; manager: own agency only. Lines are capped; the totals come from SQL and are never capped.
export const STATEMENT_MAX_LINES = 5000;
export async function agencyStatement(q: Queryable, actor: Actor, agencyId: number, from: string, to: string) {
  q = asActor(q, actor);
  const a = staff(actor, ["admin", "manager"]);
  validateDateRange(from, to, 366);
  if (!Number.isInteger(agencyId) || agencyId <= 0 || !inScope(a, agencyId)) throw NOT_FOUND();
  const ag = (await q.query<{ code: string; name: string }>("select code, name from agencies where id = $1", [agencyId])).rows[0];
  if (!ag) throw NOT_FOUND();
  const start = "($2::date::timestamp at time zone 'Asia/Ho_Chi_Minh')";
  const end = "(($3::date + 1)::timestamp at time zone 'Asia/Ho_Chi_Minh')";
  const [totals, lines] = await Promise.all([
    q.query<{ opening: string; freight: string; paid: string; adjust: string; cnt: number }>(
      `select coalesce(sum(amount_vnd) filter (where created_at < ${start}),0)::bigint as opening,
         coalesce(sum(amount_vnd) filter (where created_at >= ${start} and kind = 'freight'),0)::bigint as freight,
         coalesce(sum(amount_vnd) filter (where created_at >= ${start} and kind = 'payment'),0)::bigint as paid,
         coalesce(sum(amount_vnd) filter (where created_at >= ${start} and kind = 'adjustment'),0)::bigint as adjust,
         (count(*) filter (where created_at >= ${start}))::int as cnt
       from c_ledger_agency where agency_id = $1 and created_at < ${end}`,
      [agencyId, from, to],
    ),
    q.query<Record<string, unknown>>(
      `select id, kind, amount_vnd, trip_code, box_code, billable_kg, rate_per_kg_vnd, note, created_at from c_ledger_agency
        where agency_id = $1 and created_at >= ${start} and created_at < ${end} order by id limit ${STATEMENT_MAX_LINES}`,
      [agencyId, from, to],
    ),
  ]);
  const t = totals.rows[0];
  const opening = n(t.opening), freight = n(t.freight), paid = n(t.paid), adjust = n(t.adjust);
  return {
    agency: { id: agencyId, code: ag.code, name: ag.name }, from, to,
    openingVnd: opening, freightVnd: freight, paymentsVnd: paid, adjustmentsVnd: adjust, closingVnd: opening + freight + paid + adjust,
    lineCount: n(t.cnt), truncated: n(t.cnt) > lines.rows.length,
    lines: lines.rows.map((r) => ({
      id: n(r.id), kind: String(r.kind) as "freight" | "payment" | "adjustment", at: iso(r.created_at)!,
      tripCode: (r.trip_code as string) ?? null, boxCode: (r.box_code as string) ?? null,
      billableKg: r.billable_kg === null ? null : Number(r.billable_kg), ratePerKgVnd: r.rate_per_kg_vnd === null ? null : n(r.rate_per_kg_vnd),
      amountVnd: n(r.amount_vnd), note: (r.note as string) ?? null,
    })),
  };
}

export function reportCsv(rows: Awaited<ReturnType<typeof periodReport>>, from: string, to: string): string {
  const head = ["Mã đại lý", "Tên đại lý", "Đơn tạo", "Đơn đã giao", "Thùng niêm phong", "Cước gom (VND)", "Đại lý đã trả (VND)", "Công nợ hiện tại (VND)", "Thu hộ đã thu (VND)", "Thu hộ đã trả khách (VND)"];
  const esc = (v: unknown) => {
    if (typeof v === "number") return String(v);
    const raw = String(v);
    const safe = /^\s*[=+\-@\t\r\n]/.test(raw) ? `'${raw}` : raw;
    return `"${safe.replace(/"/g, '""')}"`;
  };
  const lines = [`${esc(`Báo cáo từ ${from} đến ${to}`)}`, head.map(esc).join(",")];
  for (const r of rows) lines.push([r.agencyCode, r.agencyName, r.ordersCreated, r.ordersDelivered, r.boxesSealed, r.freightVnd, r.paidVnd, r.balanceVnd, r.codCollectedVnd, r.codPaidVnd].map(esc).join(","));
  return `\uFEFF${lines.join("\r\n")}\r\n`; // BOM so Excel opens Vietnamese text correctly
}
