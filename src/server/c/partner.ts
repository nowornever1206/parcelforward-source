import { normalizeOrderCode } from "@/lib/orderCode";
import { ServiceError, type Actor } from "../audit";
import { type Db, type Queryable, asActor } from "../db";
import { MAX_VND, NOT_FOUND, clean, iso, n, notify, refreshCodSettled, run, staff, vndText } from "./core";

// Partner portal = data layer 3 (plan G6.5, blind shipping). Every function returns an explicit,
// hand-picked set of fields: external box code and final receiver only. Never the sender, the agency,
// internal box codes, notes or staff names.

export async function partnerTrips(q: Queryable, actor: Actor) {
  q = asActor(q, actor);
  const a = staff(actor, ["partner"]);
  const { rows } = await q.query<Record<string, unknown>>(
    `select t.code, t.status, t.created_at, r.name as route_name,
       (select count(*)::int from c_boxes b where b.trip_code = t.code) as boxes,
       (select count(*)::int from c_boxes b where b.trip_code = t.code and b.status = 'handed') as received,
       (select h.id from c_handovers h where h.trip_code = t.code and h.kind = 'trip_partner' and h.status = 'pending' order by h.id desc limit 1) as pending_id
     from c_trips t join routes r on r.id = t.route_id where t.partner_id = $1 order by t.created_at desc limit 100`,
    [a.id],
  );
  return rows.map((t) => ({ code: String(t.code), status: String(t.status), routeName: String(t.route_name), boxes: n(t.boxes), received: n(t.received), pendingHandoverId: t.pending_id === null ? null : n(t.pending_id), createdAt: iso(t.created_at)! }));
}

async function ownTrip(q: Queryable, partnerId: number, code: string) {
  const t = (await q.query<{ code: string; status: string; route_name: string; pending_id: number | null }>(
    `select t.code, t.status, r.name as route_name,
       (select h.id from c_handovers h where h.trip_code = t.code and h.kind = 'trip_partner' and h.status = 'pending' order by h.id desc limit 1) as pending_id
     from c_trips t join routes r on r.id = t.route_id where t.code = $1 and t.partner_id = $2`,
    [code.trim().toUpperCase(), partnerId],
  )).rows[0];
  if (!t) throw NOT_FOUND();
  return t;
}

export async function partnerTrip(q: Queryable, actor: Actor, code: string) {
  q = asActor(q, actor);
  const a = staff(actor, ["partner"]);
  const t = await ownTrip(q, a.id, code);
  const boxesQ = q.query<{ ext_code: string; status: string; arrival_seal_no: string | null }>(
    "select ext_code, status, arrival_seal_no from c_boxes where trip_code = $1 order by ext_code", [t.code],
  ).then((r) => r.rows.map((b) => ({ extCode: b.ext_code, received: b.status === "handed", held: b.status === "held", arrivalSealNo: b.arrival_seal_no })));
  // Shipments become visible to the partner once their boxes were handed over.
  const shipmentsQ = q.query<Record<string, unknown>>(
    `select o.code, o.receiver_name, o.receiver_phone, o.receiver_province, o.receiver_address, o.delivery_mode, o.payer, o.cod_vnd, o.status, o.checked_parcels,
       o.delivered_cod_vnd, o.fee_vnd,
       (select coalesce(sum(l.amount_vnd),0)::bigint from c_ledger_cod l where l.order_code = o.code and l.kind = 'freight' and l.stage = 'collected') as freight_collected,
       array(select b.ext_code from c_box_items i join c_boxes b on b.code = i.box_code where i.order_code = o.code order by b.ext_code) as ext_codes
     from c_orders o where o.status in ('handed','delivered','refused')
       and exists (select 1 from c_box_items i join c_boxes b on b.code = i.box_code where i.order_code = o.code and b.trip_code = $1)
     order by o.receiver_province, o.code`,
    [t.code],
  ).then((r) => r.rows.map((o) => {
    // Unit 01: receiver details only while the order is out for delivery on an open trip; after delivery,
    // refusal or trip close the partner keeps codes, status and amounts.
    const delivering = o.status === "handed" && t.status !== "closed";
    return {
    ref: String(o.code),
    receiverName: delivering ? String(o.receiver_name ?? "") : null, receiverPhone: delivering ? String(o.receiver_phone ?? "") : null,
    province: delivering ? String(o.receiver_province ?? "") : null, address: delivering ? String(o.receiver_address ?? "") : null, deliveryMode: String(o.delivery_mode ?? ""), payer: String(o.payer ?? ""), codVnd: n(o.cod_vnd),
    parcels: n(o.checked_parcels), boxes: (o.ext_codes as string[]) ?? [], status: String(o.status), collectedVnd: o.delivered_cod_vnd === null ? null : n(o.delivered_cod_vnd),
    // Receiver-pays: the freight the partner collects from the receiver, on top of the COD.
    freightVnd: freightDue(o), freightCollectedVnd: n(o.freight_collected),
    };
  }));
  const [boxes, shipments] = await Promise.all([boxesQ, shipmentsQ]);
  return { code: t.code, status: t.status, routeName: t.route_name, boxes, shipments, pendingHandoverId: t.pending_id === null ? null : n(t.pending_id) };
}

// Audit 21/11/2026: with "người nhận trả" the partner was not shown the freight and had nowhere to record it, so
// it either vanished or was booked as COD and paid out to the sender.
function freightDue(o: Record<string, unknown>): number {
  return o.payer === "receiver" && o.fee_vnd !== null && o.fee_vnd !== undefined ? n(o.fee_vnd) : 0;
}

async function partnerOrder(q: Queryable, partnerId: number, raw: string) {
  const code = normalizeOrderCode(raw);
  const o = (await q.query<{ code: string; status: string; cod_vnd: number; agency_id: number; payer: string; fee_vnd: number | null }>(
    `select o.code, o.status, o.cod_vnd, o.agency_id, o.payer, o.fee_vnd from c_orders o where o.code = $1 and exists (
       select 1 from c_box_items i join c_boxes b on b.code = i.box_code join c_trips t on t.code = b.trip_code where i.order_code = o.code and t.partner_id = $2)
     for update`,
    [code, partnerId],
  )).rows[0];
  if (!o) throw NOT_FOUND();
  return o;
}

// Delivered to the final receiver. COD collected enters ledger 3 at stage "collected".
export async function deliver(db: Db, actor: Actor, raw: string, input: { collectedVnd: number; freightCollectedVnd?: number; mediaId?: string; note?: string }) {
  db = asActor(db, actor);
  const a = staff(actor, ["partner"]);
  return run(db, a, "c.partner.delivered", normalizeOrderCode(raw), async (tx) => {
    const o = await partnerOrder(tx, a.id, raw);
    if (o.status !== "handed") throw new ServiceError("Đơn chưa được bàn giao cho bạn hoặc đã đóng.");
    const collected = Number(input.collectedVnd);
    if (!Number.isInteger(collected) || collected < 0 || collected > MAX_VND) throw new ServiceError(`Số tiền thu hộ phải là số nguyên không âm, tối đa ${vndText(MAX_VND)}.`);
    const note = clean(input.note ?? "");
    if (collected !== n(o.cod_vnd) && !note) throw new ServiceError(`Thu hộ phải là ${n(o.cod_vnd).toLocaleString("vi-VN")} ₫. Thu khác số này thì ghi lý do.`);
    const freightDueVnd = freightDue(o);
    // undefined = an internal caller reporting the freight collected as due; the web action always sends a number.
    const freight = freightDueVnd > 0 ? Number(input.freightCollectedVnd ?? freightDueVnd) : 0;
    if (!Number.isInteger(freight) || freight < 0 || freight > MAX_VND) throw new ServiceError(`Cước thu được phải là số nguyên không âm, tối đa ${vndText(MAX_VND)}.`);
    if (freight !== freightDueVnd && !note) throw new ServiceError(`Cước người nhận trả là ${freightDueVnd.toLocaleString("vi-VN")} ₫. Thu khác số này thì ghi lý do.`);
    if (input.mediaId) {
      const m = await tx.query("select 1 from c_media where id = $1 and owner = $2 and uploaded_by = $3", [input.mediaId, `order:${o.code}`, a.id]);
      if (!m.rows.length) throw new ServiceError("Ảnh giao hàng không hợp lệ.");
    }
    await tx.query("update c_orders set status = 'delivered', delivered_at = now(), delivered_cod_vnd = $2, version = version + 1, updated_at = now() where code = $1 and status = 'handed'", [o.code, collected]);
    if (collected > 0) await tx.query("insert into c_ledger_cod (order_code, stage, amount_vnd, note, recorded_by) values ($1,'collected',$2,$3,$4)", [o.code, collected, note || null, a.id]);
    if (freight > 0) await tx.query("insert into c_ledger_cod (order_code, stage, amount_vnd, note, recorded_by, kind) values ($1,'collected',$2,$3,$4,'freight')", [o.code, freight, note || null, a.id]);
    if (freight !== freightDueVnd) await notify(tx, { agencyId: n(o.agency_id), kind: "cod_mismatch", subject: o.code, message: `Đơn ${o.code}: cước người nhận trả thu được ${freight.toLocaleString("vi-VN")} ₫, khác ${freightDueVnd.toLocaleString("vi-VN")} ₫. ${note}` });
    await refreshCodSettled(tx, o.code);
    if (collected !== n(o.cod_vnd)) await notify(tx, { agencyId: n(o.agency_id), kind: "cod_mismatch", subject: o.code, message: `Đơn ${o.code}: thu hộ thực ${collected.toLocaleString("vi-VN")} ₫ khác ${n(o.cod_vnd).toLocaleString("vi-VN")} ₫. ${note}` });
    return { collected, freight };
  }, (r) => r);
}

// Receiver refused or did not pay (Q25): incident with photo; goods come back manually for now.
export async function refuse(db: Db, actor: Actor, raw: string, input: { note: string; mediaId: string }) {
  db = asActor(db, actor);
  const a = staff(actor, ["partner"]);
  const note = clean(input.note);
  if (!note) throw new ServiceError("Ghi lý do người nhận từ chối.");
  return run(db, a, "c.partner.refused", normalizeOrderCode(raw), async (tx) => {
    const o = await partnerOrder(tx, a.id, raw);
    if (o.status !== "handed") throw new ServiceError("Đơn chưa được bàn giao cho bạn hoặc đã đóng.");
    const m = await tx.query("select 1 from c_media where id = $1 and owner = $2 and uploaded_by = $3", [input.mediaId, `order:${o.code}`, a.id]);
    if (!m.rows.length) throw new ServiceError("Bắt buộc chụp ảnh.");
    await tx.query("update c_orders set status = 'refused', version = version + 1, updated_at = now() where code = $1 and status = 'handed'", [o.code]);
    await refreshCodSettled(tx, o.code);
    await tx.query("insert into c_incidents (subject, agency_id, type, note, media_id, stage, holder_user_id, reported_by) values ($1,$2,'refused',$3,$4,'handed',$5,$5)", [
      `order:${o.code}`, n(o.agency_id), note, input.mediaId, a.id,
    ]);
    await notify(tx, { agencyId: n(o.agency_id), kind: "refused", subject: o.code, message: `Đơn ${o.code}: người nhận từ chối. ${note}` });
    return {};
  });
}
