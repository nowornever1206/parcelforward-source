import { normalizeOrderCode } from "@/lib/orderCode";
import { BOX_STATUS, boxBillableKg } from "@/lib/c/labels";
import { ServiceError, type Actor, type StaffActor } from "../audit";
import { getSettings, str, type Db, type Queryable, asActor } from "../db";
import { staffSeesRow } from "./assign";
import { NOT_FOUND, agencyScope, claimClientOp, kgOk, clean, custodyOf, driverCanSeeBox, inScope, iso, loadOrder, n, randomCode, refreshOrderBoxStatus, run, setCustody, staff } from "./core";
import { incidentsFor } from "./orders";
import { isOwner } from "./pii";
import { releaseBox } from "./held";

// Boxes (plan G5): many orders per box (consolidating small orders), or one order split across
// boxes. Internal code "01-7KQ2M9XA" (random) or optional numeric "01-000128" carries the agency;
// the external code shown to the partner never leaks agency identity.

async function loadBox(q: Queryable, a: StaffActor, raw: string, forUpdate = false) {
  const code = raw.trim().toUpperCase();
  const b = (await q.query<Record<string, unknown>>(`select * from c_boxes where code = $1 or ext_code = $1${forUpdate ? " for update" : ""}`, [code])).rows[0];
  if (!b) throw NOT_FOUND();
  if (a.role === "driver") {
    if (!(await driverCanSeeBox(q, a.id, b))) throw NOT_FOUND();
    return b;
  }
  if (!inScope(a, n(b.agency_id))) throw NOT_FOUND();
  return b;
}

export async function createBox(db: Db, actor: Actor, input: { routeId: number }) {
  db = asActor(db, actor);
  const a = staff(actor, ["staff", "manager"]);
  const routeId = Number(input.routeId);
  if (!Number.isInteger(routeId) || routeId <= 0) throw new ServiceError("Tuyến không hợp lệ.");
  const settings = await getSettings(db);
  const numericMode = str(settings, "c_box_code_mode") === "numeric";
  return run(db, a, "c.box.created", null, async (tx) => {
    const ag = (await tx.query<{ code: string }>("select code from agencies where id = $1", [a.agencyId])).rows[0];
    const route = await tx.query("select 1 from routes where id = $1 and active", [routeId]);
    if (!route.rows.length) throw new ServiceError("Tuyến không hợp lệ.");
    let code = "";
    if (numericMode) {
      // Spec 2 optional mode: pure numeric [Agency]-[6-digit seq], e.g. 01-000128.
      const seqRow = (await tx.query<{ box_seq: number }>("update agencies set box_seq = box_seq + 1 where id = $1 returning box_seq", [a.agencyId])).rows[0];
      code = `${ag.code}-${String(n(seqRow.box_seq)).padStart(6, "0")}`;
    } else {
      // G2 default: agency prefix + 8 random base32 chars (40 bits) so one box code does not reveal the next.
      for (let i = 0; i < 5 && !code; i++) {
        const c = `${ag.code}-${randomCode(8)}`;
        if (!(await tx.query("select 1 from c_boxes where code = $1", [c])).rows.length) code = c;
      }
    }
    if (!code) throw new ServiceError("Không tạo được mã thùng, thử lại.");
    let ext = "";
    for (let i = 0; i < 5 && !ext; i++) {
      const c = `X${randomCode(9)}`;
      if (!(await tx.query("select 1 from c_boxes where ext_code = $1", [c])).rows.length) ext = c;
    }
    await tx.query("insert into c_boxes (code, ext_code, agency_id, route_id, created_by) values ($1,$2,$3,$4,$5)", [code, ext, a.agencyId, Number(input.routeId), a.id]);
    await setCustody(tx, `box:${code}`, { kind: "user", userId: a.id }, { reason: "box_created" });
    return { code, extCode: ext };
  }, (r) => r);
}

export async function addToBox(db: Db, actor: Actor, boxCode: string, orderRaw: string, parcels: number, opId?: string, clientAt?: string) {
  db = asActor(db, actor);
  const a = staff(actor, ["staff", "manager"]);
  if (!Number.isInteger(parcels) || parcels < 1) throw new ServiceError("Số kiện phải từ 1.");
  const code = normalizeOrderCode(orderRaw).replace(/-P\d+$/, "");
  return run(db, a, "c.box.item_added", boxCode, async (tx) => {
    if (!(await claimClientOp(tx, a.id, opId, "box_add", clientAt))) return { order: code, parcels: 0, replayed: true };
    const b = await loadBox(tx, a, boxCode, true);
    if (b.status !== "open") throw new ServiceError("Thùng đã niêm phong, không thêm được.");
    const o = await loadOrder(tx, a, code, true);
    if (n(o.agency_id) !== n(b.agency_id)) throw NOT_FOUND();
    if (!staffSeesRow(a, o)) throw NOT_FOUND();
    if (o.status === "cancelled") throw new ServiceError("Đơn đã hủy, không đóng thùng được.");
    if (!["checked", "boxed"].includes(o.status)) throw new ServiceError("Chỉ đóng thùng đơn đã kiểm xong (không bị chặn).");
    if (n(o.route_id) !== n(b.route_id)) throw new ServiceError("Đơn khác tuyến với thùng.");
    const inBoxes = n((await tx.query<{ t: number }>("select coalesce(sum(parcels),0)::int as t from c_box_items where order_code = $1", [o.code])).rows[0].t);
    if (inBoxes + parcels > n(o.checked_parcels)) throw new ServiceError(`Đơn có ${n(o.checked_parcels)} kiện, đã đóng ${inBoxes}; chỉ thêm được ${n(o.checked_parcels) - inBoxes}.`);
    await tx.query(
      "insert into c_box_items (box_code, order_code, parcels) values ($1,$2,$3) on conflict (box_code, order_code) do update set parcels = c_box_items.parcels + excluded.parcels",
      [b.code, o.code, parcels],
    );
    await refreshOrderBoxStatus(tx, o.code);
    return { order: o.code, parcels, replayed: false };
  }, (r) => r);
}

export async function removeFromBox(db: Db, actor: Actor, boxCode: string, orderCode: string) {
  db = asActor(db, actor);
  const a = staff(actor, ["staff", "manager"]);
  return run(db, a, "c.box.item_removed", boxCode, async (tx) => {
    const b = await loadBox(tx, a, boxCode, true);
    if (b.status !== "open") throw new ServiceError("Thùng đã niêm phong.");
    const o = await loadOrder(tx, a, orderCode, true);
    if (!staffSeesRow(a, o)) throw NOT_FOUND();
    const r = await tx.query("delete from c_box_items where box_code = $1 and order_code = $2 returning order_code", [b.code, o.code]);
    if (!r.rows.length) throw new ServiceError("Đơn không có trong thùng.");
    await refreshOrderBoxStatus(tx, o.code);
    return { order: o.code };
  }, (r) => r);
}

export async function measureBox(db: Db, actor: Actor, boxCode: string, m: { kg: number; l: number; w: number; h: number }) {
  db = asActor(db, actor);
  const a = staff(actor, ["staff", "manager"]);
  if (!kgOk(m.kg) || ![m.l, m.w, m.h].every((v) => typeof v === "number" && Number.isFinite(v) && v > 0 && v < 1000)) throw new ServiceError("Cân từ 0,01 kg; dài, rộng, cao lớn hơn 0 và dưới 1000 cm.");
  return run(db, a, "c.box.measured", boxCode, async (tx) => {
    const b = await loadBox(tx, a, boxCode, true);
    if (b.status !== "open") throw new ServiceError("Thùng đã niêm phong.");
    await tx.query("update c_boxes set weight_kg = $2, l = $3, w = $4, h = $5 where code = $1", [b.code, m.kg, m.l, m.w, m.h]);
    return m;
  }, (r) => r);
}

// Sealing needs the seal number and a photo of the closed box showing the seal and the box code.
export async function sealBox(db: Db, actor: Actor, boxCode: string, input: { sealNo: string; mediaId: string }, opId?: string, clientAt?: string) {
  db = asActor(db, actor);
  const a = staff(actor, ["staff", "manager"]);
  const sealNo = clean(input.sealNo, 60);
  if (!sealNo) throw new ServiceError("Nhập số niêm phong.");
  return run(db, a, "c.box.sealed", boxCode, async (tx) => {
    if (!(await claimClientOp(tx, a.id, opId, "box_seal", clientAt))) return { sealNo, replayed: true };
    const b = await loadBox(tx, a, boxCode, true);
    if (b.status !== "open") throw new ServiceError("Thùng đã niêm phong.");
    const items = n((await tx.query<{ c: number }>("select count(*)::int as c from c_box_items where box_code = $1", [b.code])).rows[0].c);
    if (!items) throw new ServiceError("Thùng trống.");
    if (!b.weight_kg || !b.l) throw new ServiceError("Cân và đo thùng trước khi niêm phong.");
    const m = await tx.query("select 1 from c_media where id = $1 and owner = $2 and purpose = 'seal_departure'", [input.mediaId, `box:${b.code}`]);
    if (!m.rows.length) throw new ServiceError("Chụp ảnh thùng đã dán niêm phong (thấy rõ tem và mã thùng) trước.");
    await tx.query("update c_boxes set status = 'sealed', seal_no = $2, sealed_at = now(), sealed_by = $3 where code = $1", [b.code, sealNo, a.id]);
    return { sealNo };
  }, (r) => r);
}

// System owner confirms a held (missing) box: it goes back to where it was and its orders are unblocked.
export async function releaseHeldBox(db: Db, actor: Actor, boxCode: string, reasonRaw: string) {
  db = asActor(db, actor);
  const a = staff(actor, ["admin"]);
  const reason = clean(reasonRaw);
  if (!reason) throw new ServiceError("Ghi lý do xác nhận.");
  return run(db, a, "c.box.released", boxCode, async (tx) => {
    const b = await loadBox(tx, a, boxCode, true);
    await releaseBox(tx, String(b.code), `Chủ hệ thống xác nhận thùng ${b.code}: ${reason}`, a.id);
    await tx.query("update c_incidents set status = 'closed', closed_by = $2, closed_at = now(), resolution = $3 where id = $1 and status = 'open'", [b.held_incident_id, a.id, `Chủ hệ thống xác nhận: ${reason}`]);
    return { reason };
  }, (r) => r);
}

export async function boxDetail(q: Queryable, actor: Actor, raw: string) {
  q = asActor(q, actor);
  const a = staff(actor, ["staff", "manager", "driver", "admin"]);
  const b = await loadBox(q, a, raw);
  const route = (await q.query<{ name: string; divisor: number }>("select name, divisor from routes where id = $1", [b.route_id])).rows[0];
  const agency = (await q.query<{ code: string; name: string }>("select code, name from agencies where id = $1", [b.agency_id])).rows[0];
  const owner = isOwner(a);
  const items = (await q.query<Record<string, unknown>>(
    `select i.order_code, i.parcels, o.checked_parcels, o.checked_items, o.receiver_name, o.receiver_province, o.status
     from c_box_items i join c_orders o on o.code = i.order_code where i.box_code = $1 order by i.order_code`, [b.code],
  )).rows.map((r) => ({
    order: String(r.order_code), parcels: n(r.parcels), orderParcels: n(r.checked_parcels), items: n(r.checked_items),
    // Invariant 9 (unit 05): no customer fields at all for drivers.
    ...(a.role === "driver" ? {} : { receiver: owner ? String(r.receiver_name ?? "") : "", province: inScope(a, n(b.agency_id)) ? String(r.receiver_province ?? "") : "" }),
    status: String(r.status),
  }));
  const media = (await q.query<{ id: string; purpose: string; kind: string; created_at: unknown }>("select id, purpose, kind, created_at from c_media where owner = $1 order by created_at", [`box:${b.code}`])).rows.map((m) => ({ id: m.id, purpose: m.purpose, kind: m.kind, at: iso(m.created_at)! }));
  const holder = await custodyOf(q, `box:${b.code}`);
  const measured = b.weight_kg !== null && b.l !== null;
  return {
    code: String(b.code), extCode: String(b.ext_code), status: String(b.status), statusVi: BOX_STATUS[String(b.status)] ?? String(b.status),
    agency: { code: agency.code, name: agency.name }, routeId: n(b.route_id), routeName: route.name, routeDivisor: n(route.divisor),
    measure: measured ? { kg: n(b.weight_kg), l: n(b.l), w: n(b.w), h: n(b.h), billableKg: boxBillableKg(n(b.weight_kg), n(b.l), n(b.w), n(b.h), n(route.divisor)) } : null,
    sealNo: (b.seal_no as string) ?? null, sealedAt: iso(b.sealed_at), arrivalSealNo: (b.arrival_seal_no as string) ?? null,
    tripCode: (b.trip_code as string) ?? null, bagCode: (b.bag_code as string) ?? null, holder: holder?.name ?? null,
    items, totals: { orders: items.length, parcels: items.reduce((t, i) => t + i.parcels, 0) },
    media, incidents: await incidentsFor(q, `box:${b.code}`, a.role === "driver"),
    canEdit: b.status === "open" && ["staff", "manager"].includes(a.role),
    heldReason: (b.held_reason as string) ?? null,
    canRelease: b.status === "held" && a.role === "admin",
  };
}

export async function listBoxes(q: Queryable, actor: Actor, filter: { status?: string } = {}) {
  q = asActor(q, actor);
  const a = staff(actor, ["staff", "manager", "admin"]);
  const scope = agencyScope(a);
  const args: unknown[] = [];
  const where: string[] = [];
  if (scope !== null) { args.push(scope); where.push(`b.agency_id = $${args.length}`); }
  if (filter.status) { args.push(filter.status); where.push(`b.status = $${args.length}`); }
  const { rows } = await q.query<Record<string, unknown>>(
    `select b.*, a.code as agency_code, r.name as route_name,
       (select count(*)::int from c_box_items i where i.box_code = b.code) as orders,
       (select coalesce(sum(parcels),0)::int from c_box_items i where i.box_code = b.code) as parcels
     from c_boxes b join agencies a on a.id = b.agency_id join routes r on r.id = b.route_id
     ${where.length ? `where ${where.join(" and ")}` : ""} order by b.created_at desc limit 300`, args,
  );
  return rows.map((b) => ({ code: String(b.code), extCode: String(b.ext_code), status: String(b.status), statusVi: BOX_STATUS[String(b.status)] ?? "", agencyCode: String(b.agency_code), routeName: String(b.route_name), routeId: n(b.route_id), bagCode: (b.bag_code as string) ?? null, orders: n(b.orders), parcels: n(b.parcels), tripCode: (b.trip_code as string) ?? null, createdAt: iso(b.created_at)! }));
}
