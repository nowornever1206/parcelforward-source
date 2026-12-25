import { ServiceError, type Actor, type StaffActor } from "../audit";
import { type Db, type Queryable, asActor } from "../db";
import { NOT_FOUND, agencyScope, claimClientOp, clean, driverCanSeeBag, inScope, iso, n, randomCode, run, setCustody, staff } from "./core";

// SPX Technique #1: Master Bagging ("Mã bao tổng / Mã lồng").
// Groups up to 50 sealed boxes of the same agency & route into ONE master bag / pallet with ONE seal.
// On trip load or partner handover, scanning the master bag expands/resolves all contained boxes in one tap,
// while preserving per-box Blind Shipping external codes and agency ledger freight accuracy.

export const BAG_STATUS: Record<string, string> = {
  open: "Đang gom thùng",
  sealed: "Đã kẹp seal bao tổng",
  in_trip: "Đang trên chuyến gom",
  handed: "Đã bàn giao trung chuyển",
  held: "Đang bị giữ (sự cố)",
};

export const MAX_BOXES_PER_BAG = 50;

async function loadBag(q: Queryable, a: StaffActor, raw: string, forUpdate = false) {
  const code = raw.trim().toUpperCase();
  const bag = (await q.query<Record<string, unknown>>(
    `select * from c_master_bags where code = $1 or ext_code = $1${forUpdate ? " for update" : ""}`,
    [code],
  )).rows[0];
  if (!bag) throw NOT_FOUND();
  if (a.role === "driver") {
    if (!(await driverCanSeeBag(q, a.id, bag))) throw NOT_FOUND();
    return bag;
  }
  if (!inScope(a, n(bag.agency_id))) throw NOT_FOUND();
  return bag;
}

export async function createMasterBag(db: Db, actor: Actor, input: { routeId: number }) {
  db = asActor(db, actor);
  const a = staff(actor, ["staff", "manager"]);
  const routeId = Number(input.routeId);
  if (!Number.isInteger(routeId) || routeId <= 0) throw new ServiceError("Tuyến không hợp lệ.");
  return run(db, a, "c.bag.created", null, async (tx) => {
    const ag = (await tx.query<{ code: string }>("select code from agencies where id = $1", [a.agencyId])).rows[0];
    const route = await tx.query("select 1 from routes where id = $1 and active", [routeId]);
    if (!route.rows.length) throw new ServiceError("Tuyến không hợp lệ.");
    let code = "";
    for (let i = 0; i < 6 && !code; i++) {
      const c = `BG-${ag.code}-${randomCode(6)}`;
      if (!(await tx.query("select 1 from c_master_bags where code = $1", [c])).rows.length) code = c;
    }
    let ext = "";
    for (let i = 0; i < 6 && !ext; i++) {
      const c = `M${randomCode(9)}`;
      if (!(await tx.query("select 1 from c_master_bags where ext_code = $1", [c])).rows.length) ext = c;
    }
    if (!code || !ext) throw new ServiceError("Không tạo được mã bao tổng, thử lại.");
    await tx.query(
      "insert into c_master_bags (code, ext_code, agency_id, route_id, created_by) values ($1,$2,$3,$4,$5)",
      [code, ext, a.agencyId, routeId, a.id],
    );
    await setCustody(tx, `bag:${code}`, { kind: "user", userId: a.id }, { reason: "bag_created" });
    return { code, extCode: ext };
  }, (r) => r);
}

export async function addBoxToMasterBag(db: Db, actor: Actor, bagCode: string, boxRaw: string, opId?: string, clientAt?: string) {
  db = asActor(db, actor);
  const a = staff(actor, ["staff", "manager"]);
  const scanned = boxRaw.trim().toUpperCase();
  return run(db, a, "c.bag.box_added", bagCode, async (tx) => {
    if (!(await claimClientOp(tx, a.id, opId, "bag_add", clientAt))) return { bagCode, boxCode: scanned, replayed: true };
    const bag = await loadBag(tx, a, bagCode, true);
    if (bag.status !== "open") throw new ServiceError("Bao tổng đã niêm phong, không thêm thùng được.");
    const count = n((await tx.query<{ c: number }>("select count(*)::int as c from c_boxes where bag_code = $1", [bag.code])).rows[0].c);
    if (count >= MAX_BOXES_PER_BAG) throw new ServiceError(`Mỗi bao tổng tối đa ${MAX_BOXES_PER_BAG} thùng.`);
    const box = (await tx.query<Record<string, unknown>>("select * from c_boxes where code = $1 or ext_code = $1 for update", [scanned])).rows[0];
    if (!box || n(box.agency_id) !== n(bag.agency_id)) throw NOT_FOUND();
    if (box.status !== "sealed") throw new ServiceError("Chỉ đưa thùng đã niêm phong vào bao tổng.");
    if (n(box.route_id) !== n(bag.route_id)) throw new ServiceError("Thùng khác tuyến với bao tổng.");
    if (box.bag_code) throw new ServiceError(`Thùng ${box.code} đã nằm trong bao tổng ${box.bag_code}.`);
    const busy = await tx.query(
      "select 1 from c_handover_items i join c_handovers h on h.id = i.handover_id where i.subject = $1 and h.status = 'pending' limit 1",
      [`box:${box.code}`],
    );
    if (busy.rows.length) throw new ServiceError(`Thùng ${box.code} đang nằm trong phiếu bàn giao chờ xác nhận.`);
    await tx.query("update c_boxes set bag_code = $2 where code = $1", [box.code, bag.code]);
    return { bagCode: String(bag.code), boxCode: String(box.code) };
  }, (r) => r);
}

export async function removeBoxFromMasterBag(db: Db, actor: Actor, bagCode: string, boxCode: string) {
  db = asActor(db, actor);
  const a = staff(actor, ["staff", "manager"]);
  return run(db, a, "c.bag.box_removed", bagCode, async (tx) => {
    const bag = await loadBag(tx, a, bagCode, true);
    if (bag.status !== "open") throw new ServiceError("Bao tổng đã niêm phong.");
    const r = await tx.query<{ code: string }>("update c_boxes set bag_code = null where code = $1 and bag_code = $2 returning code", [boxCode.trim().toUpperCase(), bag.code]);
    if (!r.rows.length) throw new ServiceError("Thùng không nằm trong bao tổng này.");
    return { bagCode: String(bag.code), boxCode: String(r.rows[0].code) };
  }, (r) => r);
}

export async function sealMasterBag(db: Db, actor: Actor, bagCode: string, input: { sealNo: string; mediaId: string }, opId?: string, clientAt?: string) {
  db = asActor(db, actor);
  const a = staff(actor, ["staff", "manager"]);
  const sealNo = clean(input.sealNo, 60);
  if (!sealNo) throw new ServiceError("Nhập số dây niêm phong bao tổng.");
  return run(db, a, "c.bag.sealed", bagCode, async (tx) => {
    if (!(await claimClientOp(tx, a.id, opId, "bag_seal", clientAt))) return { code: bagCode, sealNo, boxes: 0, replayed: true };
    const bag = await loadBag(tx, a, bagCode, true);
    if (bag.status !== "open") throw new ServiceError("Bao tổng đã niêm phong.");
    // Lock all contained boxes in canonical order and verify every box is still sealed & free of pending handovers!
    const boxes = (await tx.query<{ code: string; status: string }>(
      "select code, status from c_boxes where bag_code = $1 order by code for update",
      [bag.code],
    )).rows;
    if (!boxes.length) throw new ServiceError("Bao tổng đang trống, quét ít nhất 1 thùng vào bao trước.");
    const bad = boxes.find((b) => b.status !== "sealed");
    if (bad) throw new ServiceError(`Thùng ${bad.code} không ở trạng thái đã niêm phong, không chốt bao tổng được.`);
    const busy = await tx.query<{ subject: string }>(
      "select i.subject from c_handover_items i join c_handovers h on h.id = i.handover_id where i.subject = any($1::text[]) and h.status = 'pending' limit 1",
      [boxes.map((b) => `box:${b.code}`)],
    );
    if (busy.rows.length) throw new ServiceError(`Thùng ${busy.rows[0].subject.slice(4)} đang nằm trong bàn giao chờ xác nhận.`);
    const m = await tx.query("select 1 from c_media where id = $1 and owner = $2 and purpose = 'seal_departure'", [input.mediaId, `bag:${bag.code}`]);
    if (!m.rows.length) throw new ServiceError("Chụp ảnh dây niêm phong bao tổng trước khi chốt.");
    await tx.query("update c_master_bags set status = 'sealed', seal_no = $2, sealed_at = now(), sealed_by = $3 where code = $1", [bag.code, sealNo, a.id]);
    return { code: String(bag.code), sealNo, boxes: boxes.length };
  }, (r) => r);
}

export async function masterBagDetail(q: Queryable, actor: Actor, raw: string) {
  q = asActor(q, actor);
  const a = staff(actor, ["staff", "manager", "driver", "admin"]);
  const bag = await loadBag(q, a, raw);
  const route = (await q.query<{ name: string }>("select name from routes where id = $1", [bag.route_id])).rows[0];
  const agency = (await q.query<{ code: string; name: string }>("select code, name from agencies where id = $1", [bag.agency_id])).rows[0];
  const boxes = (await q.query<Record<string, unknown>>(
    `select b.code, b.ext_code, b.status, b.seal_no,
       (select count(*)::int from c_box_items i where i.box_code = b.code) as orders,
       (select coalesce(sum(parcels),0)::int from c_box_items i where i.box_code = b.code) as parcels
     from c_boxes b where b.bag_code = $1 order by b.code`,
    [bag.code],
  )).rows.map((b) => ({
    code: String(b.code), extCode: String(b.ext_code), status: String(b.status),
    sealNo: (b.seal_no as string) ?? null, orders: n(b.orders), parcels: n(b.parcels),
  }));
  const media = (await q.query<{ id: string; purpose: string; kind: string; created_at: unknown }>(
    "select id, purpose, kind, created_at from c_media where owner = $1 order by created_at",
    [`bag:${bag.code}`],
  )).rows.map((m) => ({ id: m.id, purpose: m.purpose, kind: m.kind, at: iso(m.created_at)! }));
  return {
    code: String(bag.code), extCode: String(bag.ext_code), status: String(bag.status),
    statusVi: BAG_STATUS[String(bag.status)] ?? String(bag.status),
    agency: { code: agency.code, name: agency.name },
    routeId: n(bag.route_id), routeName: route.name,
    sealNo: (bag.seal_no as string) ?? null, sealedAt: iso(bag.sealed_at),
    tripCode: (bag.trip_code as string) ?? null,
    boxes, media,
    totals: {
      boxes: boxes.length,
      orders: boxes.reduce((t, b) => t + b.orders, 0),
      parcels: boxes.reduce((t, b) => t + b.parcels, 0),
    },
    canEdit: bag.status === "open" && ["staff", "manager"].includes(a.role),
  };
}

export async function listMasterBags(q: Queryable, actor: Actor) {
  q = asActor(q, actor);
  const a = staff(actor, ["staff", "manager", "admin"]);
  const scope = agencyScope(a);
  const { rows } = await q.query<Record<string, unknown>>(
    `select g.*, a.code as agency_code, r.name as route_name,
       (select count(*)::int from c_boxes b where b.bag_code = g.code) as boxes
     from c_master_bags g
     join agencies a on a.id = g.agency_id
     join routes r on r.id = g.route_id
     ${scope !== null ? "where g.agency_id = $1" : ""}
     order by g.created_at desc limit 200`,
    scope !== null ? [scope] : [],
  );
  return rows.map((g) => ({
    code: String(g.code), extCode: String(g.ext_code), status: String(g.status),
    statusVi: BAG_STATUS[String(g.status)] ?? String(g.status),
    agencyCode: String(g.agency_code), routeId: n(g.route_id), routeName: String(g.route_name),
    sealNo: (g.seal_no as string) ?? null, boxes: n(g.boxes),
    tripCode: (g.trip_code as string) ?? null, createdAt: iso(g.created_at)!,
  }));
}
