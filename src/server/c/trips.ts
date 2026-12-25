import { ServiceError, type Actor } from "../audit";
import { type Db, type Queryable, asActor } from "../db";
import { NOT_FOUND, iso, n, notify, randomCode, refreshOrderBoxStatus, run, setCustody, staff } from "./core";
import { tripHasHeldBox } from "./held";
import { DRIVER_AFTER_CLOSE_MS } from "./handover";
import { now } from "../clock";

// Consolidation trips (plan G6): the owner creates a trip and assigns a driver and a transfer partner.
// The driver's access to a trip ends when the trip is closed.

export async function createTrip(db: Db, actor: Actor, input: { routeId: number; driverId: number; partnerId?: number | null }) {
  db = asActor(db, actor);
  const a = staff(actor, ["admin"]);
  return run(db, a, "c.trip.created", null, async (tx) => {
    const d = (await tx.query<{ role: string; active: boolean }>("select role, active from staff_users where id = $1", [Number(input.driverId)])).rows[0];
    if (!d || d.role !== "driver" || !d.active) throw new ServiceError("Chọn tài xế.");
    const route = (await tx.query<{ kind: string }>("select kind from routes where id = $1 and active", [Number(input.routeId)])).rows[0];
    if (!route) throw new ServiceError("Tuyến không hợp lệ.");
    // Plan 11: international trips end at Ellie, who does not use the app, so there is no partner account.
    const international = route.kind === "international";
    if (!international) {
      if (!Number.isInteger(Number(input.partnerId)) || Number(input.partnerId) <= 0) throw new ServiceError("Chọn đối tác trung chuyển.");
      const p = (await tx.query<{ role: string; active: boolean }>("select role, active from staff_users where id = $1", [Number(input.partnerId)])).rows[0];
      if (!p || p.role !== "partner" || !p.active) throw new ServiceError("Chọn đối tác trung chuyển.");
    }
    let code = "";
    for (let i = 0; i < 5 && !code; i++) {
      const c = `TR-${randomCode(6)}`;
      if (!(await tx.query("select 1 from c_trips where code = $1", [c])).rows.length) code = c;
    }
    await tx.query("insert into c_trips (code, route_id, driver_id, partner_id, created_by) values ($1,$2,$3,$4,$5)", [code, Number(input.routeId), Number(input.driverId), international ? null : Number(input.partnerId), a.id]);
    await notify(tx, { userId: Number(input.driverId), kind: "trip", subject: code, message: `Bạn được giao chuyến gom ${code}.` });
    return { code };
  }, (r) => r);
}

export async function closeTrip(db: Db, actor: Actor, code: string) {
  db = asActor(db, actor);
  const a = staff(actor, ["admin"]);
  return run(db, a, "c.trip.closed", code, async (tx) => {
    const t = (await tx.query<{ status: string }>("select status from c_trips where code = $1 for update", [code])).rows[0];
    if (!t) throw NOT_FOUND();
    if (t.status !== "handed") throw new ServiceError("Chỉ đóng chuyến đã giao xong cho trung chuyển.");
    if (await tripHasHeldBox(tx, code)) throw new ServiceError("Chuyến còn thùng thiếu đang bị giữ. Xác nhận thùng hoặc giải quyết sự cố trước khi đóng chuyến.");
    if ((await tx.query("select 1 from c_handovers where trip_code = $1 and status = 'pending' limit 1", [code])).rows.length) {
      throw new ServiceError("Chuyến còn bàn giao chưa xác nhận. Xác nhận hoặc hủy bàn giao đó trước khi đóng chuyến.");
    }
    await tx.query("update c_trips set status = 'closed', closed_at = now() where code = $1", [code]);
    return {};
  });
}

// Owner: all trips. Driver: own active loading trips (access auto-expires when handed/closed). Agency staff: trips still loading.
export async function listTrips(q: Queryable, actor: Actor) {
  q = asActor(q, actor);
  const a = staff(actor, ["admin", "driver", "staff", "manager"]);
  const isAgency = a.role === "staff" || a.role === "manager";
  const where = a.role === "admin" ? "" : a.role === "driver" ? "where t.driver_id = $1 and t.status = 'loading'" : "where t.status = 'loading'";
  const boxCountSql = isAgency
    ? "(select count(*)::int from c_boxes b where b.trip_code = t.code and b.agency_id = $1)"
    : "(select count(*)::int from c_boxes b where b.trip_code = t.code)";
  const params = a.role === "driver" ? [a.id] : isAgency ? [a.agencyId] : [];
  const { rows } = await q.query<Record<string, unknown>>(
    `select t.*, r.name as route_name, d.name as driver_name, p.name as partner_name,
       ${boxCountSql} as boxes
     from c_trips t join routes r on r.id = t.route_id join staff_users d on d.id = t.driver_id left join staff_users p on p.id = t.partner_id
     ${where} order by t.created_at desc limit 200`,
    params,
  );
  return rows.map((t) => ({ code: String(t.code), status: String(t.status), routeId: n(t.route_id), routeName: String(t.route_name), driverName: String(t.driver_name), partnerName: a.role === "admin" || a.role === "driver" ? String(t.partner_name ?? "Hãng (không dùng app)") : "", boxes: n(t.boxes), createdAt: iso(t.created_at)! }));
}

// Manifest grouped by agency: "Đại lý 01: 15 thùng / 10 đơn". Agency staff only see their own group.
export async function tripManifest(q: Queryable, actor: Actor, code: string) {
  q = asActor(q, actor);
  const a = staff(actor, ["admin", "driver", "staff", "manager"]);
  const t = (await q.query<Record<string, unknown>>(
    `select t.*, r.name as route_name, r.kind as route_kind, d.name as driver_name, p.name as partner_name from c_trips t join routes r on r.id = t.route_id
     join staff_users d on d.id = t.driver_id left join staff_users p on p.id = t.partner_id where t.code = $1`, [code.trim().toUpperCase()],
  )).rows[0];
  if (!t) throw NOT_FOUND();
  // Driver access auto-expires once all boxes are handed over (status = 'handed' or 'closed'), after a short
  // while so the page that just handed the trip over can still show the result (E2E audit 21/11/2026).
  const justHanded = t.status === "handed" && t.handed_at !== null && now().getTime() - new Date(t.handed_at as string | Date).getTime() < DRIVER_AFTER_CLOSE_MS;
  const full = a.role === "admin" || (a.role === "driver" && n(t.driver_id) === a.id && (t.status === "loading" || justHanded));
  if (!full && !(["staff", "manager"].includes(a.role) && t.status === "loading")) throw NOT_FOUND();
  const boxes = (await q.query<Record<string, unknown>>(
    `select b.code, b.ext_code, b.status, b.agency_id, b.held_reason, b.bag_code, a.code as agency_code, a.name as agency_name,
       (select count(*)::int from c_box_items i where i.box_code = b.code) as orders,
       (select coalesce(sum(parcels),0)::int from c_box_items i where i.box_code = b.code) as parcels
     from c_boxes b join agencies a on a.id = b.agency_id
     where (b.trip_code = $1 or b.held_trip_code = $1) ${full ? "" : "and b.agency_id = $2"} order by a.code, b.code`,
    full ? [t.code] : [t.code, a.agencyId],
  )).rows;
  // SWE optimization: single batched query instead of N+1 loop per box.
  const boxCodes = boxes.map((b) => String(b.code));
  const boxOrderMap = new Map<string, string[]>();
  if (boxCodes.length) {
    const itemRows = (await q.query<{ box_code: string; order_code: string }>(
      "select box_code, order_code from c_box_items where box_code = any($1::text[]) order by order_code",
      [boxCodes],
    )).rows;
    for (const r of itemRows) {
      const list = boxOrderMap.get(r.box_code) ?? [];
      list.push(r.order_code);
      boxOrderMap.set(r.box_code, list);
    }
  }
  const groups = new Map<string, { agencyCode: string; agencyName: string; boxes: number; orders: Set<string>; parcels: number }>();
  for (const b of boxes) {
    const key = String(b.agency_code);
    const g = groups.get(key) ?? { agencyCode: key, agencyName: String(b.agency_name), boxes: 0, orders: new Set<string>(), parcels: 0 };
    g.boxes += 1;
    g.parcels += n(b.parcels);
    for (const oc of boxOrderMap.get(String(b.code)) ?? []) g.orders.add(oc);
    groups.set(key, g);
  }
  const handovers = (await q.query<{ id: number; kind: string; status: string; agency_id: number | null }>(
    "select id, kind, status, agency_id from c_handovers where trip_code = $1 order by id", [t.code],
  )).rows.filter((h) => full || n(h.agency_id) === a.agencyId).map((h) => ({ id: n(h.id), kind: h.kind, status: h.status }));
  return {
    code: String(t.code), status: String(t.status), routeId: n(t.route_id), routeName: String(t.route_name), driverName: String(t.driver_name), partnerName: full ? String(t.partner_name ?? "Hãng (không dùng app)") : "",
    international: t.route_kind === "international",
    orders: full ? (await q.query<{ order_code: string; ellie_tracking: string | null }>(
      "select distinct i.order_code, o.ellie_tracking from c_box_items i join c_boxes b on b.code = i.box_code join c_orders o on o.code = i.order_code where b.trip_code = $1 order by i.order_code", [t.code],
    )).rows.map((r) => ({ code: r.order_code, ellieTracking: r.ellie_tracking })) : [],
    isDriver: n(t.driver_id) === a.id, full,
    groups: [...groups.values()].map((g) => ({ agencyCode: g.agencyCode, agencyName: g.agencyName, boxes: g.boxes, orders: g.orders.size, parcels: g.parcels })),
    boxes: boxes.map((b) => ({
      code: String(b.code), extCode: String(b.ext_code), status: String(b.status), agencyCode: String(b.agency_code),
      agencyName: String(b.agency_name), bagCode: (b.bag_code as string) ?? null,
      heldReason: (b.held_reason as string) ?? null,
      orderCodes: boxOrderMap.get(String(b.code)) ?? [],
      orders: n(b.orders), parcels: n(b.parcels),
    })),
    handovers,
  };
}

export async function tripOptions(q: Queryable, actor: Actor) {
  q = asActor(q, actor);
  staff(actor, ["admin"]);
  const drivers = (await q.query<{ id: number; name: string; code: string | null }>("select u.id, u.name, a.code from staff_users u left join agencies a on a.id = u.agency_id where u.role = 'driver' and u.active order by u.name")).rows.map((d) => ({ id: n(d.id), name: d.code ? `${d.name} (ĐL ${d.code})` : d.name }));
  const partners = (await q.query<{ id: number; name: string }>("select id, name from staff_users where role = 'partner' and active order by name")).rows.map((p) => ({ id: n(p.id), name: p.name }));
  return { drivers, partners };
}

/* ------------------------------------------------ hand over to Ellie (plan 11) */

const trackingOf = (v: unknown) => String(v ?? "").trim().toUpperCase().replace(/\s+/g, "");

// The courier hands the trip's boxes to Ellie, who does not use the app. Proof on our side: a photo of Ellie's
// receipt (uploaded on a box of the trip) and Ellie's tracking number for every order, which the customer then
// sees. Only for international trips, once every box is loaded and no handover is still pending.
export async function handToEllie(db: Db, actor: Actor, code: string, input: { mediaId: string; trackings: Record<string, string> }) {
  db = asActor(db, actor);
  const a = staff(actor, ["driver", "admin"]);
  const tripCode = String(code).trim().toUpperCase();
  return run(db, a, "c.trip.handed_ellie", null, async (tx) => {
    const t = (await tx.query<{ status: string; driver_id: number; kind: string }>(
      "select t.status, t.driver_id, r.kind from c_trips t join routes r on r.id = t.route_id where t.code = $1 for update of t", [tripCode],
    )).rows[0];
    if (!t || (a.role === "driver" && n(t.driver_id) !== a.id)) throw NOT_FOUND();
    if (t.kind !== "international") throw new ServiceError("Chỉ chuyến quốc tế mới giao hãng. Chuyến nội địa giao cho đối tác trung chuyển.");
    if (t.status !== "loading") throw new ServiceError("Chuyến đã giao xong.");
    if ((await tx.query("select 1 from c_handovers where trip_code = $1 and status = 'pending'", [tripCode])).rows.length) throw new ServiceError("Còn phiếu bàn giao kho → xe gom chưa xác nhận.");
    const boxes = (await tx.query<{ code: string; status: string }>("select code, status from c_boxes where trip_code = $1 order by code for update", [tripCode])).rows;
    if (!boxes.length) throw new ServiceError("Chuyến chưa có thùng nào.");
    const notLoaded = boxes.filter((b) => b.status !== "in_trip");
    if (notLoaded.length) throw new ServiceError(`Thùng chưa lên xe: ${notLoaded.map((b) => b.code).join(", ")}.`);
    if (await tripHasHeldBox(tx, tripCode)) throw new ServiceError("Chuyến còn thùng đang bị giữ do sự cố.");
    const m = (await tx.query<{ owner: string; purpose: string }>("select owner, purpose from c_media where id = $1", [String(input.mediaId)])).rows[0];
    if (!m || m.purpose !== "ellie_receipt" || !boxes.some((b) => m.owner === `box:${b.code}`)) throw new ServiceError("Chụp ảnh phiếu nhận hàng của hãng trước.");
    const orders = (await tx.query<{ order_code: string }>(
      "select distinct i.order_code from c_box_items i join c_boxes b on b.code = i.box_code where b.trip_code = $1 order by 1", [tripCode],
    )).rows.map((r) => r.order_code);
    // Multi-box + unboxed-parcel safety: refuse handing an order to Ellie if any parcel isn't boxed on this trip.
    const splitMissing = (await tx.query<{ order_code: string; box_code: string }>(
      "select order_code, box_code from pf_order_boxes($1::text[]) where coalesce(trip_code, '') <> $2",
      [orders, tripCode],
    )).rows;
    if (splitMissing.length) {
      throw new ServiceError(`Đơn ${splitMissing[0].order_code} còn thùng ${splitMissing[0].box_code} chưa lên chuyến này; phải gom đủ thùng trước khi giao hãng.`);
    }
    const unboxed = (await tx.query<{ code: string }>(
      `select o.code from c_orders o where o.code = any($1::text[])
       and coalesce((select sum(i.parcels) from c_box_items i where i.order_code = o.code), 0) < coalesce(o.checked_parcels, 0)`,
      [orders],
    )).rows;
    if (unboxed.length) {
      throw new ServiceError(`Đơn ${unboxed[0].code} vẫn còn kiện chưa đóng thùng; phải đóng đủ kiện trước khi giao hãng.`);
    }
    const missing = orders.filter((o) => !/^[A-Z0-9-]{4,40}$/.test(trackingOf(input.trackings?.[o])));
    if (missing.length) throw new ServiceError(`Nhập mã vận đơn (4-40 chữ/số) cho đơn: ${missing.join(", ")}.`);
    const seen = new Set<string>();
    for (const o of orders) {
      const tr = trackingOf(input.trackings[o]);
      if (seen.has(tr)) throw new ServiceError(`Mã vận đơn ${tr} bị nhập cho 2 đơn.`);
      seen.add(tr);
    }
    // A number already used by an earlier trip would show one customer another's shipment. This read runs under the
    // driver's RLS and cannot see other agencies' orders, so the unique index c_orders_ellie_tracking_uq (migration 029)
    // is the real guard; the 23505 below turns it into the message.
    for (const b of boxes) {
      await tx.query("update c_boxes set status = 'handed' where code = $1", [b.code]);
      await setCustody(tx, `box:${b.code}`, { kind: "customer" }, { reason: "ellie_handed", tripCode });
    }
    await tx.query(
      `update c_master_bags set status = 'handed'
       where trip_code = $1 and status = 'in_trip'
         and not exists (select 1 from c_boxes b where b.bag_code = c_master_bags.code and b.status <> 'handed')`,
      [tripCode],
    );
    for (const o of orders) {
      await tx.query("update c_orders set ellie_tracking = $2, ellie_handed_at = now(), ellie_receipt_media_id = $3 where code = $1", [o, trackingOf(input.trackings[o]), String(input.mediaId)]).catch((e) => {
        if ((e as { code?: string }).code === "23505") throw new ServiceError(`Mã vận đơn ${trackingOf(input.trackings[o])} đã dùng cho một đơn khác. Kiểm tra lại phiếu của hãng.`);
        throw e;
      });
      await refreshOrderBoxStatus(tx, o);
    }
    await tx.query("update c_trips set status = 'handed', handed_at = now() where code = $1", [tripCode]);
    const agencies = (await tx.query<{ agency_id: number }>("select distinct agency_id from c_boxes where trip_code = $1", [tripCode])).rows;
    for (const g of agencies) await notify(tx, { agencyId: n(g.agency_id), kind: "ellie_handed", subject: tripCode, message: `Chuyến ${tripCode} đã giao hãng (${orders.length} đơn, có mã vận đơn).` });
    return { trip: tripCode, orders: orders.length, boxes: boxes.length };
  }, (r) => r);
}
