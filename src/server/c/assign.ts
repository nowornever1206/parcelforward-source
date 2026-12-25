import { normalizeOrderCode } from "@/lib/orderCode";
import { ServiceError, type Actor, type StaffActor } from "../audit";
import { type Db, type Queryable, asActor } from "../db";
import { loadOrder, n, notify, notifyOrderPeople, run, staff } from "./core";

// Order assignment (plan 08: G1). A staff account ("nhân viên") sees only its own orders:
//  - the order assigned to it by the agency manager, or
//  - while nobody is assigned: the order it received at the warehouse (PIC) or created itself.
// Managers see every order of their agency; the owner sees all.

// Plan 09 R2: a customer bringing goods to the counter is served by whoever is on duty, so every staff account
// of the agency sees a drop-off order while it waits at the counter (quote accepted, goods not yet taken).
const COUNTER_SQL = "(o.status = 'declared' and o.send_mode = 'dropoff' and o.quote_confirmed_at is not null)";

// SQL condition on c_orders aliased `o`; `param` is the placeholder holding the staff user id.
export function staffSeesSql(param: string): string {
  return `(o.assigned_user_id = ${param} or (o.assigned_user_id is null and (o.pic_user_id = ${param} or o.created_by = ${param})) or ${COUNTER_SQL})`;
}

export function staffSeesRow(a: StaffActor, o: Record<string, unknown>): boolean {
  if (a.role !== "staff") return true;
  if (o.status === "declared" && o.send_mode === "dropoff" && o.quote_confirmed_at !== null && o.quote_confirmed_at !== undefined) return true;
  const assigned = o.assigned_user_id === null || o.assigned_user_id === undefined ? null : n(o.assigned_user_id);
  if (assigned !== null) return assigned === a.id;
  return n(o.pic_user_id) === a.id || n(o.created_by) === a.id;
}

// Staff accounts of the order's agency, for the manager's assignment list.
export async function agencyStaff(q: Queryable, actor: Actor, code: string) {
  q = asActor(q, actor);
  const a = staff(actor, ["manager", "admin"]);
  const o = await loadOrder(q, a, normalizeOrderCode(code));
  return (await q.query<{ id: number; name: string }>(
    "select id, name from staff_users where agency_id = $1 and role = 'staff' and active order by name", [n(o.agency_id)],
  )).rows.map((r) => ({ id: n(r.id), name: r.name }));
}

export async function assignOrder(db: Db, actor: Actor, rawCode: string, userId: number | null) {
  db = asActor(db, actor);
  const a = staff(actor, ["manager", "admin"]);
  const code = normalizeOrderCode(rawCode);
  return run(db, a, "c.order.assigned", code, async (tx) => {
    const o = await loadOrder(tx, a, code, true);
    let toName: string | null = null;
    if (userId !== null) {
      const u = (await tx.query<{ name: string }>("select name from staff_users where id = $1 and role = 'staff' and active and agency_id = $2", [Number(userId), n(o.agency_id)])).rows[0];
      if (!u) throw new ServiceError("Chỉ giao được cho nhân viên của đại lý này.");
      toName = u.name;
    }
    const from = o.assigned_user_id === null ? null : n(o.assigned_user_id);
    if (from === userId) throw new ServiceError("Đơn đã giao cho người này.");
    await tx.query("update c_orders set assigned_user_id = $2, version = version + 1, updated_at = now() where code = $1", [o.code, userId]);
    if (userId !== null) await notify(tx, { userId, kind: "assigned", subject: o.code, message: `${a.name} giao cho bạn đơn ${o.code}.` });
    // Unit 06: whoever created the order learns who has it now (it may drop out of their own list).
    if (userId !== null) await notifyOrderPeople(tx, [o.code], [a.id, userId, from], "assigned", (c) => `Đơn ${c} đã giao cho ${toName}.`);
    return { from, to: userId, toName };
  }, (r) => r);
}
