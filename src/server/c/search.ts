import { normalizeOrderCode } from "@/lib/orderCode";
import type { Actor } from "../audit";
import { type Queryable, asActor } from "../db";
import { staffSeesRow } from "./assign";
import { driverCanSeeBag, driverCanSeeBox, driverCanSeeOrder, inScope, n, staff } from "./core";
import { listOrders } from "./orders";

// One search box for the consolidation area (plan 04: H3.6). Returns the page to open:
//  - master bag code (internal or ext)    -> the bag
//  - box code (internal or external)      -> the box (respects driverCanSeeBox expiry!)
//  - order code or parcel code            -> the order
//  - sender phone or name (owner only)    -> the order if exactly one matches, else the order list
// Unit 03: the list path never carries the term (no phone or name in URLs); the caller keeps it in a cookie.
export const ORDER_LIST = "/ops/orders";

export async function searchTarget(q: Queryable, actor: Actor, raw: string): Promise<string> {
  q = asActor(q, actor);
  const a = staff(actor, ["admin", "manager", "staff", "driver"]);
  const term = String(raw ?? "").trim().slice(0, 100);
  if (!term) return ORDER_LIST;
  const code = normalizeOrderCode(term);

  const bag = (await q.query<{ code: string; agency_id: number; trip_code: string | null; status: string }>(
    "select code, agency_id, trip_code, status from c_master_bags where code = $1 or ext_code = $1",
    [code],
  )).rows[0];
  if (bag) {
    const canSeeBag = a.role === "driver" ? await driverCanSeeBag(q, a.id, bag) : inScope(a, n(bag.agency_id));
    if (canSeeBag) return `/ops/bags/${encodeURIComponent(bag.code)}`;
  }

  const box = (await q.query<Record<string, unknown>>(
    "select code, agency_id, trip_code, status from c_boxes where code = $1 or ext_code = $1",
    [code],
  )).rows[0];
  if (box) {
    const canSeeBox = a.role === "driver"
      ? await driverCanSeeBox(q, a.id, box)
      : inScope(a, n(box.agency_id));
    if (canSeeBox) return `/ops/boxes/${encodeURIComponent(String(box.code))}`;
  }

  const o = (await q.query<Record<string, unknown> & { code: string; agency_id: number }>(
    `select o.code, o.agency_id, o.status, o.send_mode, o.quote_confirmed_at, o.assigned_user_id, o.pic_user_id, o.created_by from c_orders o
     where o.code = $1 or o.code = (select p.order_code from c_parcels p where p.code = $1)`, [code],
  )).rows[0];
  if (o && inScope(a, n(o.agency_id)) && staffSeesRow(a, o) && (await driverCanSeeOrder(q, a, o))) return `/ops/orders/${encodeURIComponent(o.code)}`;

  const found = await listOrders(q, a, { search: term });
  if (found.length === 1) return `/ops/orders/${encodeURIComponent(found[0].code)}`;
  return ORDER_LIST;
}
