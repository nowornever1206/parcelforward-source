import { randomFillSync, randomInt } from "node:crypto";
import { generateOrderCode, isValidOrderCode, normalizeOrderCode } from "@/lib/orderCode";
import { POLICY_VERSION } from "@/lib/policy";
import { isPlausibleVnPhone, normalizeVnPhone } from "@/lib/phone";
import { C_STATUS, orderStatusVi, parcelCode, type CStatus } from "@/lib/c/labels";
import { ceilToHalfKg } from "@/lib/weight";
import { ServiceError, audit, type Actor, type StaffActor } from "../audit";
import { randomToken, sha256 } from "../crypto";
import { termKey } from "../auth";
import { asActor, asCustomer, asSystem, getSettings, num, type Db, type Queryable } from "../db";
import { staffSeesRow, staffSeesSql } from "./assign";
import { NOT_FOUND, agencyScope, claimClientOp, clean, custodyOf, driverCanSeeOrder, driverSeesSql, iso, loadOrder, n, notify, notifyMany, notifyOrderPeople, receiveIfAllTakenInAgency, refreshCodSettled, refreshOrderBoxStatus, run, setCustody, setOrderStatus, staff, MAX_VND, vndText, kgOk } from "./core";
import { orderHasHeldBox } from "./held";
import { HIDDEN_PII, HIDDEN_SHORT, isOwner, redactAuditDetail, restorePiiRefs, setPiiAside } from "./pii";
import { SPECIAL_KEYS } from "@/lib/c/goods";
import { isItemUnit } from "@/lib/c/units";
import { bindLinkDevice, clearLinkDevices, LINK_VERIFY_MAX_FAILS, linkDeviceTrusted, requireLinkDevice, type LinkDevice } from "./linkDevice";
import { TERMS_VERSION } from "@/lib/terms";
import { countryVi, isIntlCountry } from "@/lib/c/countries";
import { intlAddressErrors, normalizePostcode } from "@/lib/c/address";
import { isVnProvince } from "@/lib/vnProvinces";
import { customerProfileByPhone, ensureCustomerProfile, upsertCustomerProfile, type VerifiedCustomerCookie } from "./customers";

/* ------------------------------------------------------------------ create */

export async function createDraft(db: Db, actor: Actor, input: { senderPhone: string; senderName?: string; routeId: number; agencyId?: number }) {
  db = asActor(db, actor);
  const a = staff(actor, ["manager", "staff", "admin"]);
  const agencyId = a.role === "admin" ? Number(input.agencyId) : (a.agencyId as number);
  return insertDraft(db, a, agencyId, input);
}

/** Where the goods go. The customer picks this, never a route (owner decision 13/12/2026). */
export type Destination = { kind: "domestic"; province: string } | { kind: "international"; country: string };

export function destinationError(d: Destination | undefined): string | null {
  if (!d || (d.kind !== "domestic" && d.kind !== "international")) return "Chọn gửi trong nước hay quốc tế.";
  if (d.kind === "domestic" && !isVnProvince(d.province)) return "Chọn tỉnh/thành nhận hàng.";
  if (d.kind === "international" && !isIntlCountry(d.country)) return "Chọn nước nhận hàng.";
  return null;
}

/** The route for a destination: international → the active international route; domestic → the active route that
 *  lists this province, else one that lists none (serves every province). */
export async function routeForDestination(q: Queryable, d: Destination): Promise<number> {
  const rows = (await q.query<{ id: number; dest_provinces: string[] | null }>(
    "select id, dest_provinces from routes where active and kind = $1 order by name, id", [d.kind])).rows;
  if (d.kind === "international") {
    if (!rows.length) throw new ServiceError("Hiện chưa nhận gửi quốc tế.");
    return n(rows[0].id);
  }
  const hit = rows.find((r) => (r.dest_provinces ?? []).includes(d.province)) ?? rows.find((r) => !(r.dest_provinces ?? []).length);
  if (!hit) throw new ServiceError(`Chưa có tuyến giao tới ${d.province}. Liên hệ đại lý.`);
  return n(hit.id);
}

// Owner decisions 12–13/12/2026: a signed-in customer starts an order from their page. Same draft as a staff-made
// one, with no creator; the route comes from the destination. The action limits requests per client address.
export async function createDraftPublic(db: Db, input: { senderPhone: string; senderName?: string; agencyId: number; dest: Destination }) {
  const err = destinationError(input.dest);
  if (err) throw new ServiceError(err);
  const routeId = await routeForDestination(db, input.dest);
  return insertDraft(db, null, Number(input.agencyId), { ...input, routeId });
}

// What the customer may pick on the first steps: agencies (names only) and which kinds of destination are served.
export async function publicRequestOptions(q: Queryable) {
  const agencies = (await q.query<{ id: number; name: string }>("select id, name from agencies where active order by name")).rows.map((r) => ({ id: n(r.id), name: r.name }));
  const kinds = (await q.query<{ kind: "domestic" | "international" }>("select distinct kind from routes where active")).rows.map((r) => r.kind);
  return { agencies, domestic: kinds.includes("domestic"), international: kinds.includes("international") };
}

async function insertDraft(db: Db, a: StaffActor | null, agencyId: number, input: { senderPhone: string; senderName?: string; routeId: number; dest?: Destination }) {
  if (!agencyId) throw new ServiceError("Chọn đại lý.");
  if (!isPlausibleVnPhone(input.senderPhone ?? "")) throw new ServiceError("Số điện thoại người gửi không hợp lệ.");
  const route = await db.query("select 1 from routes where id = $1 and active", [Number(input.routeId)]);
  if (!route.rows.length) throw new ServiceError("Tuyến không hợp lệ.");
  const ag = await db.query("select 1 from agencies where id = $1 and active", [agencyId]);
  if (!ag.rows.length) throw new ServiceError("Đại lý không hợp lệ.");

  let code = "";
  for (let i = 0; i < 5 && !code; i++) {
    const c = generateOrderCode((len) => randomFillSync(new Uint8Array(len)));
    // As the system: a code taken by another agency must be seen too (the caller's own view hides it).
    if (!(await asSystem(db).query("select 1 from c_orders where code = $1", [c])).rows.length) code = c;
  }
  if (!code) throw new ServiceError("Không tạo được mã đơn, thử lại.");
  const token = randomToken(24);
  const s = await getSettings(db);
  const expires = new Date(Date.now() + num(s, "c_link_days") * 86400000);
  const pickup = String(randomInt(100000, 1000000));
  return run(db, a ?? { type: "customer", orderCode: code, method: "self" }, "c.order.created", code, async (tx) => {
    const cust = await ensureCustomerProfile(tx, input.senderPhone);
    await tx.query(
      `insert into c_orders (code, origin_agency_id, agency_id, route_id, customer_id, link_token_hash, link_expires_at, pickup_code, sender_phone, sender_phone_norm, sender_name, created_by, receiver_province, dest_country)
       values ($1,$2,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [code, agencyId, Number(input.routeId), cust.id, sha256(token), expires.toISOString(), pickup, clean(input.senderPhone, 30), normalizeVnPhone(input.senderPhone), clean(input.senderName ?? "", 120) || null, a?.id ?? null,
        input.dest?.kind === "domestic" ? input.dest.province : null, input.dest?.kind === "international" ? input.dest.country.toUpperCase() : null],
    );
    // No phone number in the message; skipExternal: a public form must not be able to flood Telegram / email.
    if (!a) await notify(tx, { agencyId, kind: "new_request", subject: code, message: `Khách tự tạo đơn ${code} trên trang công khai, đang chờ khai báo.`, skipExternal: true });
    return { code, token };
  }, (r) => ({ code: r.code }));
}

// A new link (the old one stops working). Only while the customer may still edit.
// Owner-only customer PII policy: once the customer has submitted their declaration, only the system
// owner (admin) may regenerate a secret declaration link (prevents staff/managers from opening /k/[token] to read PII).
export async function regenerateLink(db: Db, actor: Actor, code: string) {
  db = asActor(db, actor);
  const a = staff(actor, ["manager", "staff", "admin"]);
  const token = randomToken(24);
  const s = await getSettings(db);
  return run(db, a, "c.order.link_regenerated", code, async (tx) => {
    const o = await loadOrder(tx, a, code, true);
    if (!staffSeesRow(a, o)) throw NOT_FOUND();
    if (o.status === "cancelled" || o.erased_at) throw new ServiceError("Đơn đã hủy hoặc đã xóa dữ liệu.");
    if (o.locked_at) throw new ServiceError("Kho đã bắt đầu kiểm, khách không còn sửa được.");
    if (o.declared_at && !isOwner(a)) {
      throw new ServiceError("Khách đã khai báo thông tin; chỉ chủ hệ thống mới được cấp lại link khai báo.", "forbidden");
    }
    // Unit 10a (M5): remember the owner issued this link; browsers trusted from now on are flagged (linkDevice.ts).
    await tx.query("update c_orders set link_token_hash = $2, link_expires_at = $3, link_owner_regen_at = $4, updated_at = now() where code = $1",
      [o.code, sha256(token), new Date(Date.now() + num(s, "c_link_days") * 86400000).toISOString(), isOwner(a) ? new Date().toISOString() : null]);
    await clearLinkDevices(tx, o.code); // the new link starts with no trusted browser
    return { token };
  }, () => ({}));
}

// Unit 01 (owner, 05/12/2026): the link lives as long as the order. It closes once the order is finished (handed to
// Ellie with a tracking number, delivered, refused) or cancelled; link_expires_at (c_link_days) only ends drafts never declared.
// An erased order has no link at all. `open: false` = the page sends the holder to /track/[code] (no personal data there).
export async function linkByToken(q: Queryable, token: string): Promise<{ code: string; status: string; open: boolean } | null> {
  if (!token || token.length > 100) return null;
  // Unit 10b: the token is the proof; nobody is known yet, so the lookup by its hash runs as the system.
  const { rows } = await asSystem(q).query<{ code: string; status: string; open: boolean }>(
    `select code, status, (status not in ('delivered','refused','cancelled')
       and not (status = 'handed' and ellie_tracking is not null)
       and (status <> 'draft' or link_expires_at > now())) as open
     from c_orders where link_token_hash = $1 and erased_at is null`, [sha256(token)]);
  return rows[0] ?? null;
}

export async function orderCodeByToken(q: Queryable, token: string): Promise<string | null> {
  const l = await linkByToken(q, token);
  return l?.open ? l.code : null;
}

/* ----------------------------------------------------- customer (layer 1) */

export type DeclareInput = {
  senderName: string;
  senderAddress: string;
  receiverName: string;
  receiverPhone: string;
  receiverProvince: string;
  receiverAddress: string;
  deliveryMode: "door" | "depot";
  /** Plan 09 R2: driver comes to pick up, or the customer brings the goods to the agency. */
  sendMode?: "pickup" | "dropoff";
  /** Plan 09 R3: goods with special rules in the parcels (keys of SPECIAL_GOODS). */
  specialGoods?: string[];
  payer: "sender" | "receiver";
  codVnd: number;
  parcels: number;
  weightKg: number;
  /** unit: one of ITEM_UNITS; missing = "cái" (older callers). */
  items: { name: string; qty: number; unit?: string }[];
  note?: string;
  noProhibited: boolean;
  /** C2: agreed to the data-processing policy (src/lib/policy.ts). */
  policyAccepted: boolean;
  /** Plan 11, international route only: destination country (ISO 2 letters), foreign city/postcode, declared value. */
  destCountry?: string;
  receiverCity?: string;
  receiverPostcode?: string;
  declaredValueUsd?: number;
  /** Owner decision 13/12/2026: the customer may go back and change their phone or where the goods go, while the
   *  goods are still with them. The destination is receiverProvince (domestic) or destCountry (international). */
  senderPhone?: string;
  routeKind?: "domestic" | "international";
};

export function validateDeclare(d: DeclareInput, international = false): string[] {
  const e: string[] = [];
  if (d.senderPhone !== undefined && !isPlausibleVnPhone(d.senderPhone)) e.push("Số điện thoại người gửi không hợp lệ.");
  if (!clean(d.senderName)) e.push("Nhập tên người gửi.");
  if (!clean(d.senderAddress)) e.push("Nhập địa chỉ lấy hàng.");
  if (!clean(d.receiverName)) e.push("Nhập tên người nhận.");
  if (international) {
    if (!isIntlCountry(d.destCountry ?? "")) e.push("Chọn nước nhận.");
    if (!/^\+?[0-9 ().-]{6,24}$/.test(String(d.receiverPhone ?? "").trim()) || String(d.receiverPhone ?? "").replace(/\D/g, "").length < 6) e.push("Số điện thoại người nhận không hợp lệ (ghi kèm mã nước, vd. +1 408 555 0100).");
    if (isIntlCountry(d.destCountry ?? "")) {
      e.push(...Object.values(intlAddressErrors({ country: d.destCountry ?? "", address: d.receiverAddress, city: d.receiverCity ?? "", state: d.receiverProvince, postcode: d.receiverPostcode ?? "" })));
    }
    const v = Number(d.declaredValueUsd);
    if (!Number.isFinite(v) || v <= 0 || v > 100000) e.push("Nhập tổng giá trị hàng (USD), lớn hơn 0.");
    if (d.codVnd !== 0) e.push("Đơn quốc tế không có thu hộ.");
  } else {
    if (!isPlausibleVnPhone(d.receiverPhone ?? "")) e.push("Số điện thoại người nhận không hợp lệ.");
    if (!isVnProvince(d.receiverProvince)) e.push("Chọn tỉnh/thành người nhận trong danh sách.");
    if (!clean(d.receiverAddress)) e.push("Nhập địa chỉ người nhận.");
  }
  if (d.deliveryMode !== "door" && d.deliveryMode !== "depot") e.push("Chọn cách giao.");
  if (d.payer !== "sender" && d.payer !== "receiver") e.push("Chọn người trả cước.");
  if (d.sendMode !== undefined && d.sendMode !== "pickup" && d.sendMode !== "dropoff") e.push("Chọn cách gửi hàng.");
  if (d.specialGoods !== undefined && (!Array.isArray(d.specialGoods) || d.specialGoods.some((k) => !SPECIAL_KEYS.includes(k as never)))) e.push("Loại hàng cần lưu ý không hợp lệ.");
  if (!Number.isInteger(d.codVnd) || d.codVnd < 0) e.push("Tiền thu hộ phải là số nguyên VND, không âm.");
  else if (d.codVnd > MAX_VND) e.push(`Tiền thu hộ tối đa ${vndText(MAX_VND)}.`);
  if (!Number.isInteger(d.parcels) || d.parcels < 1 || d.parcels > 500) e.push("Số kiện từ 1 đến 500.");
  if (!kgOk(d.weightKg)) e.push("Cân nặng từ 0,01 kg đến dưới 10.000 kg.");
  if (!Array.isArray(d.items) || d.items.length < 1 || d.items.length > 100 || d.items.some((i) => !clean(i.name) || !Number.isInteger(i.qty) || i.qty < 1)) e.push("Khai ít nhất một món hàng, số lượng từ 1.");
  else if (d.items.some((i) => i.unit !== undefined && !isItemUnit(i.unit))) e.push("Đơn vị của món hàng không hợp lệ.");
  if (d.policyAccepted !== true) e.push("Cần đồng ý chính sách xử lý dữ liệu cá nhân.");
  if (d.noProhibited !== true) e.push("Cần cam kết không gửi hàng cấm.");
  return e;
}

async function isInternationalOrder(q: Queryable, code: string) {
  const r = (await q.query<{ kind: string }>("select r.kind from c_orders o join routes r on r.id = o.route_id where o.code = $1", [code])).rows[0];
  return r?.kind === "international";
}

const CUSTOMER: (code: string) => Actor = (code) => ({ type: "customer", orderCode: code, method: "link" });
const EDITABLE_BY_CUSTOMER = ["draft", "declared", "picked_up", "received"];

// Customer declares (or edits) through the link. Locked from the moment the warehouse starts checking.
export async function declare(
  db: Db,
  token: string,
  input: DeclareInput,
  opts?: { isStaffDevice?: boolean; verifiedProfile?: VerifiedCustomerCookie; device?: LinkDevice },
) {
  const code = await orderCodeByToken(db, token);
  if (!code) throw new ServiceError("Link không hợp lệ hoặc đã hết hạn. Liên hệ đại lý để nhận link mới.", "auth");
  db = asCustomer(db, code);
  let international = await isInternationalOrder(db, code);
  // The customer went back to "Gửi đi đâu": keep the route if it still serves the destination, else pick one.
  let newRouteId: number | null = null;
  if (input.routeKind !== undefined) {
    const dest: Destination = input.routeKind === "international" ? { kind: "international", country: String(input.destCountry ?? "") } : { kind: "domestic", province: String(input.receiverProvince ?? "") };
    const destErr = destinationError(dest);
    if (destErr) throw new ServiceError(destErr);
    const cur = (await db.query<{ route_id: number; kind: string; dest_provinces: string[] | null }>(
      "select o.route_id, r.kind, r.dest_provinces from c_orders o join routes r on r.id = o.route_id where o.code = $1", [code])).rows[0];
    const served = cur.dest_provinces ?? [];
    const fits = cur.kind === dest.kind && (dest.kind === "international" || !served.length || served.includes(dest.province));
    if (!fits) {
      newRouteId = await routeForDestination(db, dest);
      international = dest.kind === "international";
    }
  }
  const errors = validateDeclare(input, international);
  if (errors.length) throw new ServiceError(errors.join(" "));
  const s = await getSettings(db);
  const customer = CUSTOMER(code);
  return run(db, customer, "c.order.declared", code, async (tx) => {
    const o = (await tx.query<Record<string, unknown>>("select * from c_orders where code = $1 for update", [code])).rows[0];
    await requireLinkDevice(tx, code, opts?.device, customer);
    if (o.locked_at || !EDITABLE_BY_CUSTOMER.includes(String(o.status))) throw new ServiceError("Kho đã bắt đầu kiểm, thông tin đã khóa. Liên hệ đại lý nếu cần sửa.", "locked");
    const parcelsFixed = !["draft", "declared"].includes(String(o.status));
    const newPhone = input.senderPhone !== undefined && normalizeVnPhone(input.senderPhone) !== String(o.sender_phone_norm ?? "") ? input.senderPhone : null;
    if (parcelsFixed && (newRouteId !== null || newPhone !== null)) throw new ServiceError("Hàng đã rời tay bạn, không đổi được nơi nhận hay số điện thoại người gửi. Liên hệ đại lý.");
    if (parcelsFixed && input.parcels !== n(o.declared_parcels)) throw new ServiceError("Tài xế đã nhận hàng, không đổi được số kiện. Liên hệ đại lý.");
    const items = input.items.map((i) => ({ name: clean(i.name, 200), qty: i.qty, unit: isItemUnit(i.unit) ? i.unit : "cái" }));
    const itemCount = items.reduce((t, i) => t + i.qty, 0);
    if (parcelsFixed && (itemCount !== n(o.declared_items) || Math.round(input.codVnd) !== n(o.cod_vnd) || input.payer !== o.payer || Math.round(Number(input.weightKg) * 100) / 100 !== n(o.declared_weight_kg))) {
      throw new ServiceError("Hàng đã rời tay khách, không đổi được số món, tiền thu hộ, người trả cước hoặc cân nặng khai báo. Liên hệ đại lý.");
    }
    const cust = await upsertCustomerProfile(tx, {
      phone: newPhone ?? String(o.sender_phone),
      fullName: clean(input.senderName, 120),
      defaultAddress: clean(input.senderAddress),
      isStaffDevice: opts?.isStaffDevice,
      verifiedProfile: opts?.verifiedProfile,
    });
    const fields: Record<string, unknown> = {
      sender_name: clean(input.senderName, 120), sender_address: clean(input.senderAddress),
      receiver_name: clean(input.receiverName, 120), receiver_phone: clean(input.receiverPhone, 30),
      receiver_province: clean(input.receiverProvince, 80), receiver_address: clean(input.receiverAddress),
      delivery_mode: input.deliveryMode, payer: input.payer, cod_vnd: input.codVnd,
      declared_parcels: input.parcels, declared_items: itemCount, declared_weight_kg: Math.round(Number(input.weightKg) * 100) / 100,
      declared_note: clean(input.note ?? "") || null, no_prohibited: true,
      send_mode: input.sendMode ?? "pickup",
      ...(international ? {
        dest_country: String(input.destCountry).toUpperCase(), receiver_city: clean(input.receiverCity ?? "", 120),
        receiver_postcode: normalizePostcode(clean(input.receiverPostcode ?? "", 20)), declared_value_usd: Math.round(Number(input.declaredValueUsd) * 100) / 100,
      } : { dest_country: null, receiver_city: null, receiver_postcode: null, declared_value_usd: null }),
      ...(newRouteId !== null ? { route_id: newRouteId } : {}),
      ...(newPhone !== null ? { sender_phone: clean(newPhone, 30), sender_phone_norm: normalizeVnPhone(newPhone) } : {}),
    };
    const special = [...new Set(input.specialGoods ?? [])].sort();
    const changes = o.declared_at
      ? Object.entries(fields).filter(([k, v]) => (typeof v === "number" ? Number(o[k]) !== v : String(o[k] ?? "") !== String(v ?? ""))).map(([k, v]) => ({ field: k, from: o[k] ?? null, to: v }))
      : [];
    if (o.declared_at && JSON.stringify(o.special_goods ?? []) !== JSON.stringify(special)) changes.push({ field: "special_goods", from: o.special_goods ?? [], to: special });
    const oldItems = ((o.declared_items_json as { name: string; qty: number; unit?: string }[]) ?? []).map((i) => ({ name: i.name, qty: Number(i.qty), unit: i.unit || "cái" }));
    if (o.declared_at && JSON.stringify(oldItems) !== JSON.stringify(items)) changes.push({ field: "items", from: o.declared_items_json ?? [], to: items });
    // R1: a change after the quote voids it while the goods are still with the customer; the agency quotes again.
    const voidQuote = String(o.status) === "declared" && o.quoted_at !== null && changes.length > 0;
    const cols = Object.keys(fields);
    await tx.query(
      `update c_orders set ${cols.map((c, i) => `${c} = $${i + 2}`).join(", ")}, customer_id = $${cols.length + 5}, declared_items_json = $${cols.length + 2}, declared_at = coalesce(declared_at, now()), consent_at = now(), consent_policy_version = $${cols.length + 3},
       special_goods = $${cols.length + 4}, status = case when status = 'draft' then 'declared' else status end, version = version + 1, updated_at = now()
       ${voidQuote ? ", quote_fee_vnd = null, quote_note = null, quoted_at = null, quoted_by = null, quote_confirmed_at = null, terms_version = null, fee_vnd = null" : ""} where code = $1`,
      [code, ...cols.map((c) => fields[c]), JSON.stringify(items), POLICY_VERSION, JSON.stringify(special), cust.id],
    );
    if (voidQuote) await notify(tx, { agencyId: n(o.agency_id), kind: "quote_void", subject: code, message: `Đơn ${code}: khách sửa khai sau khi báo giá, cần báo giá lại.` });
    else if (!o.declared_at) await notify(tx, { agencyId: n(o.agency_id), kind: "declared", subject: code, message: `Đơn ${code}: khách đã khai, chờ báo giá.` });
    if (!parcelsFixed) {
      const existing = n((await tx.query<{ c: number }>("select count(*)::int as c from c_parcels where order_code = $1", [code])).rows[0].c);
      for (let i = existing + 1; i <= input.parcels; i++) {
        await tx.query("insert into c_parcels (code, order_code, seq) values ($1,$2,$3)", [parcelCode(code, i), code, i]);
        await setCustody(tx, `parcel:${parcelCode(code, i)}`, { kind: "customer" }, { reason: "declared" });
      }
      for (let i = existing; i > input.parcels; i--) {
        await tx.query("delete from c_custody where subject = $1", [`parcel:${parcelCode(code, i)}`]);
        await tx.query("delete from c_parcels where order_code = $1 and seq = $2", [code, i]);
      }
    }
    const cap = num(s, "c_cod_cap_vnd");
    if (cap > 0 && input.codVnd > cap) {
      await notify(tx, { agencyId: n(o.agency_id), kind: "cod_cap", subject: code, message: `Đơn ${code}: thu hộ ${input.codVnd.toLocaleString("vi-VN")} ₫ vượt trần, cần quản lý duyệt.` });
    }
    // The browser that sends the first declaration becomes the customer's trusted device, unless a staff
    // account is signed in on it (declaring for the customer at the counter): then the customer proves
    // their own phone with the receiver's number.
    const deviceSecret = !o.declared_at && opts?.device !== undefined && !opts?.isStaffDevice ? await bindLinkDevice(tx, code, "declare") : null;
    return {
      code,
      changes: await setPiiAside(tx, code, changes),
      customerId: cust.id,
      customerVersion: cust.version,
      canSetProfileCookie: cust.canSetProfileCookie,
      deviceSecret,
      staffDevice: Boolean(opts?.isStaffDevice),
    };
  }, (r) => ({ changes: r.changes, ...(r.staffDevice ? { staffDevice: true } : {}) }));
}

/* ------------------------------------------------ quote (plan 09 R1, R5) */

// The agency sends the price. Only once the customer has declared everything and sent at least one photo
// (sơ đồ: "thiếu bước nào thì không chốt được"). Quoting again replaces the previous quote and its confirmation.
export async function quoteOrder(db: Db, actor: Actor, code: string, input: { feeVnd: number; note?: string }) {
  db = asActor(db, actor);
  const a = staff(actor, ["manager", "staff", "admin"]);
  const fee = Number(input.feeVnd);
  if (!Number.isInteger(fee) || fee < 0) throw new ServiceError("Cước báo giá phải là số nguyên VND, không âm.");
  if (fee > MAX_VND) throw new ServiceError(`Cước tối đa ${vndText(MAX_VND)}.`);
  return run(db, a, "c.order.quoted", normalizeOrderCode(code), async (tx) => {
    const o = await loadOrder(tx, a, normalizeOrderCode(code), true);
    if (!staffSeesRow(a, o)) throw NOT_FOUND();
    if (o.status !== "declared") throw new ServiceError(o.status === "draft" ? "Khách chưa khai xong, chưa báo giá được." : "Đơn đã qua bước báo giá.");
    const photos = n((await tx.query<{ c: number }>("select count(*)::int as c from c_media where owner = $1 and purpose = 'declare'", [`order:${o.code}`])).rows[0].c);
    if (photos < 1) throw new ServiceError("Khách chưa gửi ảnh hàng. Nhắc khách chụp ảnh trên link khai báo trước khi báo giá.");
    await tx.query(
      "update c_orders set quote_fee_vnd = $2, quote_note = $3, quoted_at = now(), quoted_by = $4, quote_confirmed_at = null, terms_version = null, version = version + 1, updated_at = now() where code = $1",
      [o.code, fee, clean(input.note ?? "", 500) || null, a.id],
    );
    return { feeVnd: fee, previous: o.quote_fee_vnd === null ? null : n(o.quote_fee_vnd) };
  }, (r) => r);
}

// The customer accepts the quote and the terms of service through the link. After this the goods may be
// picked up (or brought to the agency). The quoted price becomes the order's freight.
export async function confirmQuote(db: Db, token: string, input: { termsAccepted: boolean; feeVnd: number }, device?: LinkDevice) {
  const code = await orderCodeByToken(db, token);
  if (!code) throw new ServiceError("Link không hợp lệ hoặc đã hết hạn. Liên hệ đại lý để nhận link mới.", "auth");
  db = asCustomer(db, code);
  if (input.termsAccepted !== true) throw new ServiceError("Cần đồng ý điều khoản dịch vụ.");
  const customer = CUSTOMER(code);
  return run(db, customer, "c.order.quote_confirmed", code, async (tx) => {
    const o = (await tx.query<Record<string, unknown>>("select * from c_orders where code = $1 for update", [code])).rows[0];
    await requireLinkDevice(tx, code, device, customer);
    if (o.status !== "declared" || o.quoted_at === null) throw new ServiceError("Đơn chưa có báo giá để xác nhận.");
    if (o.quote_confirmed_at !== null) return { feeVnd: n(o.quote_fee_vnd), already: true };
    // The page may show an old quote if the agency quoted again meanwhile: confirm only the price the customer saw.
    if (n(o.quote_fee_vnd) !== Number(input.feeVnd)) throw new ServiceError("Đại lý vừa đổi báo giá. Tải lại trang để xem giá mới.", "conflict");
    await tx.query(
      "update c_orders set quote_confirmed_at = now(), terms_version = $2, fee_vnd = quote_fee_vnd, version = version + 1, updated_at = now() where code = $1",
      [code, TERMS_VERSION],
    );
    await notify(tx, { agencyId: n(o.agency_id), kind: "quote_confirmed", subject: code, message: `Đơn ${code}: khách đã đồng ý báo giá ${vndText(n(o.quote_fee_vnd))}${o.send_mode === "dropoff" ? ", khách sẽ tự mang hàng tới" : ", chờ tài xế lấy hàng"}.` });
    // Unit 06: every driver of the agency hears that a pickup is ready. Code and count only (invariant 9).
    if (o.send_mode !== "dropoff") {
      const drivers = (await tx.query<{ id: number }>("select id from staff_users where agency_id = $1 and role = 'driver' and active", [o.agency_id])).rows;
      await notifyMany(tx, drivers.map((d) => ({ userId: n(d.id), kind: "pickup_ready", subject: code, message: `Đơn ${code} chờ lấy hàng: ${n(o.declared_parcels)} kiện. Xem "Đơn chờ lấy".`, skipExternal: true })));
    }
    return { feeVnd: n(o.quote_fee_vnd), already: false };
  }, (r) => r);
}

export async function customerView(q: Queryable, token: string, verifiedProfile?: VerifiedCustomerCookie, device?: LinkDevice) {
  const code = await orderCodeByToken(q, token);
  if (!code) return null;
  return customerViewForCode(q, code, verifiedProfile, device);
}

// The same view when the caller already resolved the link to its order (the /k page, through linkGate).
export async function customerViewForCode(q: Queryable, code: string, verifiedProfile?: VerifiedCustomerCookie, device?: LinkDevice) {
  q = asCustomer(q, code);
  const [v, trusted] = await Promise.all([customerViewOf(q, code, verifiedProfile), linkDeviceTrusted(q, code, device)]);
  if (trusted) return { ...v, needsDevice: false };
  // Another browser (for example the staff member who sent the link): progress only, nothing the customer typed,
  // no pickup code, no actions.
  return {
    ...v, needsDevice: true,
    editable: false, declared: null, senderNamePrefill: "", senderAddressPrefill: "", customerCode: null,
    showPickupQr: false, pickupPayload: null, photoCount: 0,
  };
}

// Read-only tracking after code + sender phone were verified (/track): progress, parcel codes, quote state.
// No declaration form and no pickup QR: those stay on the secret link the agency sent.
export async function trackView(q: Queryable, code: string) {
  q = asCustomer(q, code);
  const exists = await q.query("select 1 from c_orders where code = $1 and erased_at is null", [code]);
  if (!exists.rows.length) return null;
  const v = await customerViewOf(q, code, null);
  return { code: v.code, status: v.status, statusVi: v.statusVi, agencyName: v.agencyName, routeName: v.routeName, parcels: v.parcels, sendMode: v.sendMode, quote: v.quote, feeVnd: v.feeVnd, international: v.international, destCountry: v.destCountryVi, ellieTracking: v.ellieTracking };
}

export function computeEstimateVnd(weightKg: unknown, agencyRate: unknown, agencyMinFee: unknown, routeRate: unknown): number | null {
  if (weightKg === null || weightKg === undefined) return null;
  const hasAgencyTariff = agencyRate !== null && agencyRate !== undefined;
  const effRate = hasAgencyTariff ? n(agencyRate) : n(routeRate ?? 0);
  const effMin = hasAgencyTariff ? n(agencyMinFee ?? 0) : 0;
  if (effRate <= 0 && effMin <= 0) return null;
  // Billed by the half kilo, like the box freight (src/lib/weight.ts): 2.1 kg -> 2.5 kg. Integer half-kilos
  // times the rate avoids float noise (+1 ₫).
  const halves = Math.round(ceilToHalfKg(n(weightKg)) * 2);
  return Math.max(effMin, Math.ceil((halves * effRate) / 2));
}

async function customerViewOf(q: Queryable, code: string, verifiedProfile?: VerifiedCustomerCookie) {
  const o = (await q.query<Record<string, unknown>>(
    `select o.*, r.name as route_name, r.rate_per_kg_vnd, r.kind as route_kind, a.name as agency_name,
            ar.rate_per_kg_vnd as agency_rate_per_kg_vnd, ar.min_fee_vnd as agency_min_fee_vnd
     from c_orders o
     join routes r on r.id = o.route_id
     join agencies a on a.id = o.agency_id
     left join c_agency_rates ar on ar.agency_id = o.agency_id and ar.route_id = o.route_id
     where o.code = $1`,
    [code],
  )).rows[0];
  const international = o.route_kind === "international";
  const [parcels, photos, profile] = await Promise.all([
    q.query<{ code: string }>("select code from c_parcels where order_code = $1 order by seq", [code]).then((r) => r.rows.map((p) => p.code)),
    q.query<{ id: string }>("select id from c_media where owner = $1 and purpose = 'declare' order by created_at", [`order:${code}`]).then((r) => r.rows.map((m) => m.id)),
    o.sender_phone_norm ? customerProfileByPhone(q, String(o.sender_phone_norm)) : Promise.resolve(null),
  ]);
  // Security (Spec 5.2 + Owner-Only PII + EGM Blocker #1): ONLY auto-prefill cross-agency saved address/name
  // when the browser proves via its signed, version-bound HttpOnly pf_cust cookie that it belongs to this customer.
  const allowPrefill = Boolean(
    profile &&
    verifiedProfile &&
    profile.id === verifiedProfile.id &&
    profile.version === verifiedProfile.version,
  );
  const status = String(o.status) as CStatus;
  // R1: the goods leave the customer only after the customer accepted the quote.
  const ready = status === "declared" && o.quote_confirmed_at !== null;
  const estimateVnd = computeEstimateVnd(o.declared_weight_kg, o.agency_rate_per_kg_vnd, o.agency_min_fee_vnd, o.rate_per_kg_vnd);
  return {
    code,
    status,
    international,
    destCountryVi: countryVi(o.dest_country as string | null),
    ellieTracking: international && o.ellie_tracking ? String(o.ellie_tracking) : null,
    statusVi: international && status === "handed" ? "Đã giao hãng, đang bay tới nước nhận" : status === "declared" ? (o.quoted_at === null ? "Khách đã khai, chờ đại lý báo giá" : !ready ? "Đã có báo giá, chờ bạn xác nhận" : o.send_mode === "dropoff" ? "Đã chốt, chờ bạn mang hàng tới đại lý" : "Đã chốt, chờ tài xế lấy hàng") : C_STATUS[status].vi,
    agencyName: String(o.agency_name),
    routeName: String(o.route_name),
    editable: !o.locked_at && EDITABLE_BY_CUSTOMER.includes(status),
    parcelsEditable: ["draft", "declared"].includes(status),
    sendMode: (o.send_mode as "pickup" | "dropoff") ?? "pickup",
    estimateVnd,
    quote: status === "declared" && o.quoted_at !== null
      ? { feeVnd: n(o.quote_fee_vnd), note: (o.quote_note as string) ?? null, confirmed: o.quote_confirmed_at !== null }
      : null,
    feeVnd: o.fee_vnd === null ? null : n(o.fee_vnd),
    showPickupQr: ready,
    pickupPayload: ready ? `PK:${code}:${o.pickup_code}` : null,
    parcels,
    photoCount: photos.length,
    declared: o.declared_at
      ? {
          senderName: String(o.sender_name ?? ""), senderAddress: String(o.sender_address ?? ""),
          receiverName: String(o.receiver_name ?? ""), receiverPhone: String(o.receiver_phone ?? ""),
          receiverProvince: String(o.receiver_province ?? ""), receiverAddress: String(o.receiver_address ?? ""),
          deliveryMode: o.delivery_mode as "door" | "depot", payer: o.payer as "sender" | "receiver", codVnd: n(o.cod_vnd),
          parcels: n(o.declared_parcels), weightKg: n(o.declared_weight_kg), items: (o.declared_items_json as { name: string; qty: number; unit?: string }[]) ?? [],
          note: String(o.declared_note ?? ""), sendMode: (o.send_mode as "pickup" | "dropoff") ?? "pickup", specialGoods: (o.special_goods as string[]) ?? [],
          destCountry: String(o.dest_country ?? ""), receiverCity: String(o.receiver_city ?? ""), receiverPostcode: String(o.receiver_postcode ?? ""),
          declaredValueUsd: o.declared_value_usd === null ? null : Number(o.declared_value_usd),
        }
      : null,
    // Steps 1–2 of the form (the customer typed these; this page opens only for their Google account).
    senderPhone: String(o.sender_phone ?? ""),
    destProvince: international ? "" : String(o.receiver_province ?? ""),
    destCountry: international ? String(o.dest_country ?? "") : "",
    /** The goods are still with the customer: phone and destination may change. */
    canChangeDest: ["draft", "declared"].includes(status),
    senderNamePrefill: String(o.sender_name ?? (allowPrefill ? profile?.fullName : null) ?? ""),
    senderAddressPrefill: String(o.sender_address ?? (allowPrefill ? profile?.defaultAddress : null) ?? ""),
    customerCode: allowPrefill ? (profile?.code ?? null) : null,
  };
}

/* --------------------------------------------------------- staff reads */

export type COrderListRow = { code: string; status: CStatus; statusVi: string; agencyCode: string; senderName?: string; senderPhone?: string; receiverName?: string; receiverProvince?: string; parcels: number | null; codVnd: number; updatedAt: string; createdAt: string };

export const ORDER_PAGE_SIZE = 50;
type OrderFilter = { search?: string; status?: string; page?: number };

/** First page (50 rows) of the order list; screens with a page control use listOrdersPage. */
export async function listOrders(q: Queryable, actor: Actor, filter: OrderFilter = {}): Promise<COrderListRow[]> {
  q = asActor(q, actor);
  return (await listOrdersPage(q, actor, filter)).rows;
}

// Unit 04: 50 rows per page (offset paging, newest change first) and only the columns the list shows; personal
// data columns are not even read for anyone but the owner.
export async function listOrdersPage(q: Queryable, actor: Actor, filter: OrderFilter = {}): Promise<{ rows: COrderListRow[]; page: number; hasMore: boolean }> {
  q = asActor(q, actor);
  const a = staff(actor, ["manager", "staff", "driver", "admin"]);
  const page = Math.min(10_000, Math.max(1, Math.trunc(Number(filter.page)) || 1));
  const owner = isOwner(a);
  const scope = agencyScope(a);
  const args: unknown[] = [];
  const where: string[] = [];
  if (scope !== null) { args.push(scope); where.push(`o.agency_id = $${args.length}`); }
  if (a.role === "staff") { args.push(a.id); where.push(staffSeesSql(`$${args.length}`)); }
  if (a.role === "driver") { args.push(a.id); where.push(driverSeesSql(`$${args.length}`)); }
  if (filter.status) { args.push(filter.status); where.push(`o.status = $${args.length}`); }
  const full = filter.search?.trim() ?? "";
  const asPhone = normalizeVnPhone(full);
  const asCode = normalizeOrderCode(full);
  if (owner && full && isPlausibleVnPhone(asPhone) && /^[\d\s.+-]+$/.test(full)) {
    // A whole phone number or a whole order code: exact match on an index (a "contains" search reads every
    // order, 350 ms at 100,000 orders). Only the system owner may search by customer phone/name.
    args.push(asPhone); where.push(`o.sender_phone_norm = $${args.length}`);
  } else if (full && isValidOrderCode(asCode)) {
    args.push(asCode); where.push(`o.code = $${args.length}`);
  } else if (filter.search?.trim()) {
    args.push(`%${filter.search.trim().toLowerCase()}%`);
    const i = args.length;
    if (owner) {
      let c = `(lower(o.code) like $${i} or lower(coalesce(o.sender_name,'')) like $${i} or lower(coalesce(o.receiver_name,'')) like $${i}`;
      const ph = normalizeVnPhone(filter.search);
      if (ph.length >= 3) { args.push(`%${ph}%`); c += ` or o.sender_phone_norm like $${args.length}`; }
      where.push(`${c})`);
    } else {
      where.push(`lower(o.code) like $${i}`);
    }
  }
  const pii = owner ? "o.sender_name, o.sender_phone, o.receiver_name" : "null as sender_name, null as sender_phone, null as receiver_name";
  const { rows: found } = await q.query<Record<string, unknown>>(
    `select o.code, o.status, a.code as agency_code, ${pii}, ${a.role === "driver" ? "null as receiver_province" : "o.receiver_province"}, o.checked_parcels, o.declared_parcels, o.cod_vnd, o.updated_at, o.created_at, o.quoted_at, o.quote_confirmed_at, o.send_mode
     from c_orders o join agencies a on a.id = o.agency_id ${where.length ? `where ${where.join(" and ")}` : ""}
     order by o.updated_at desc, o.code limit ${ORDER_PAGE_SIZE + 1} offset ${(page - 1) * ORDER_PAGE_SIZE}`,
    args,
  );
  const hasMore = found.length > ORDER_PAGE_SIZE;
  const rows: COrderListRow[] = found.slice(0, ORDER_PAGE_SIZE).map((r) => ({
    code: String(r.code), status: r.status as CStatus, statusVi: orderStatusVi({ ...r, status: r.status as CStatus }), agencyCode: String(r.agency_code),
    // Invariant 9 (unit 05): no customer fields at all for drivers.
    ...(a.role === "driver" ? {} : {
      senderName: owner ? String(r.sender_name ?? "") : "",
      senderPhone: owner ? String(r.sender_phone) : HIDDEN_SHORT,
      receiverName: owner ? String(r.receiver_name ?? "") : "",
      receiverProvince: String(r.receiver_province ?? ""),
    }),
    parcels: a.role === "staff" && ["received", "checking"].includes(String(r.status))
      ? null
      : r.checked_parcels !== null
        ? n(r.checked_parcels)
        : r.declared_parcels !== null
          ? n(r.declared_parcels)
          : null,
    codVnd: a.role === "driver" ? 0 : n(r.cod_vnd), updatedAt: iso(r.updated_at)!, createdAt: iso(r.created_at)!,
  }));
  return { rows, page, hasMore };
}

export type PickupQueueRow = { code: string; parcels: number | null; weightKg: number | null; routeName: string; acceptedAt: string };

// "Đơn chờ lấy" (unit 05): orders of the driver's agency whose quote is accepted, going by pickup, not yet picked
// up. Only codes, counts, weight and route: nothing about the customer (invariant 9).
export async function pickupQueue(q: Queryable, actor: Actor): Promise<PickupQueueRow[]> {
  q = asActor(q, actor);
  const a = staff(actor, ["driver"]);
  if (!a.agencyId) return [];
  const { rows } = await q.query<Record<string, unknown>>(
    `select o.code, o.declared_parcels, o.declared_weight_kg, r.name as route_name, o.quote_confirmed_at
       from c_orders o join routes r on r.id = o.route_id
      where o.agency_id = $1 and o.status = 'declared' and o.send_mode = 'pickup' and o.quote_confirmed_at is not null
      order by o.quote_confirmed_at, o.code limit 100`,
    [a.agencyId],
  );
  return rows.map((r) => ({
    code: String(r.code), parcels: r.declared_parcels === null ? null : n(r.declared_parcels),
    weightKg: r.declared_weight_kg === null ? null : n(r.declared_weight_kg), routeName: String(r.route_name), acceptedAt: iso(r.quote_confirmed_at)!,
  }));
}

export async function orderDetail(q: Queryable, actor: Actor, rawCode: string) {
  q = asActor(q, actor);
  const a = staff(actor, ["manager", "staff", "driver", "admin"]);
  const owner = isOwner(a);
  const isDriver = a.role === "driver";
  const o = await loadOrder(q, a, normalizeOrderCode(rawCode));
  if (!staffSeesRow(a, o)) throw NOT_FOUND(); // G1: staff see only orders assigned to them
  if (isDriver && !(await driverCanSeeOrder(q, a, o))) throw NOT_FOUND(); // Driver access expires after handover
  const code = o.code;
  // Blind count (plan 4.1): warehouse staff do not see what the customer declared BEFORE or DURING counting.
  const blind = a.role === "staff" && ["received", "checking"].includes(o.status);
  // The reads below do not depend on each other: run them together (one round trip each against a far database).
  const metaQ = q.query<Record<string, unknown>>(
    `select a.code as agency_code, a.name as agency_name, oa.code as origin_agency_code, oa.name as origin_agency_name,
            r.name as route_name, r.code as route_code, r.rate_per_kg_vnd, r.kind as route_kind,
            ar.rate_per_kg_vnd as agency_rate_per_kg_vnd, ar.min_fee_vnd as agency_min_fee_vnd,
            qu.name as quoted_name, pu.name as pic_name, ru.name as resolved_name, cu.name as created_name, au.name as assignee_name
     from c_orders o join agencies a on a.id = o.agency_id join agencies oa on oa.id = o.origin_agency_id join routes r on r.id = o.route_id
     left join c_agency_rates ar on ar.agency_id = o.agency_id and ar.route_id = o.route_id
     left join staff_users pu on pu.id = o.pic_user_id left join staff_users ru on ru.id = o.resolved_by left join staff_users cu on cu.id = o.created_by
     left join staff_users au on au.id = o.assigned_user_id left join staff_users qu on qu.id = o.quoted_by
     where o.code = $1`,
    [code],
  ).then((r) => r.rows[0]);
  // SWE optimization (EGM #6): fetch all parcel custodies in 1 joined query instead of N+1 custodyOf calls.
  const parcelsQ = blind
    ? Promise.resolve([])
    : q.query<{ code: string; holder_kind: string | null; holder_name: string | null }>(
        // The subject is built in a materialized step: joined as c.subject = 'parcel:' || p.code, row security kept
        // PostgreSQL off the custody index and it read every custody row, 2.5 s per order page for staff with
        // 150,000 parcels (red team on Docker, 17/12/2026). Same in receiveAllTakenInAgency (core.ts).
        `with p as materialized (select code, seq, 'parcel:' || code as subject from c_parcels where order_code = $1)
         select p.code, c.holder_kind, u.name as holder_name
         from p
         left join c_custody c on c.subject = p.subject
         left join staff_users u on u.id = c.holder_user_id
         order by p.seq`,
        [code],
      ).then((r) => r.rows.map((p) => ({
        code: p.code,
        holder: p.holder_kind === "customer" ? "Khách" : p.holder_name ?? "",
      })));
  const boxesQ = q.query<{ box_code: string; parcels: number; status: string }>(
    "select i.box_code, i.parcels, b.status from c_box_items i join c_boxes b on b.code = i.box_code where i.order_code = $1 order by i.box_code",
    [code],
  ).then((r) => r.rows.map((b) => ({ code: b.box_code, parcels: n(b.parcels), status: b.status })));
  const mediaQ = isDriver
    ? Promise.resolve([])
    : q.query<{ id: string; purpose: string; kind: string; created_at: unknown }>(
        "select id, purpose, kind, created_at from c_media where owner = $1 order by created_at", [`order:${code}`],
      ).then((r) => r.rows
        .filter((m) => !(blind && m.purpose === "declare"))
        .map((m) => ({ id: m.id, purpose: m.purpose, kind: m.kind, at: iso(m.created_at)! })));
  const historyQ = isDriver
    ? Promise.resolve([])
    : q.query<{ at: unknown; actor_label: string; action: string; outcome: string; detail: Record<string, unknown> }>(
        "select at, actor_label, action, outcome, detail from audit_log where order_code = $1 and action <> 'order.viewed' order by id", [code],
      ).then(async (r) => {
        const rows = r.rows.map((h) => ({
          at: iso(h.at)!, actor: h.actor_label ?? "", action: h.action, outcome: h.outcome,
          detail: o.erased_at ? {} : redactAuditDetail(h.detail ?? {}, owner, { blind, action: h.action }),
        })); // C3 + Owner-only PII: erased orders hide old values; non-owners get PII fields redacted
        if (owner && !o.erased_at) await restorePiiRefs(q, rows.map((h) => h.detail));
        return rows;
      });
  const custLedgerQ = isDriver
    ? Promise.resolve([])
    : q.query<{ amount_vnd: number; method: string; note: string | null; created_at: unknown }>(
        "select amount_vnd, method, note, created_at from c_ledger_customer where order_code = $1 order by id", [code],
      ).then((r) => r.rows.map((l) => ({ amountVnd: n(l.amount_vnd), method: l.method, note: l.note, at: iso(l.created_at)! })));
  const codQ = isDriver
    ? Promise.resolve({ collected: 0, remitted: 0, toAgency: 0, toCustomer: 0, atPartner: 0, atOwner: 0, atAgency: 0 })
    : codPositionFor(q, code);
  const [meta, parcels, boxes, incidents, media, history, custLedger, cod, transferOn] = await Promise.all([
    metaQ, parcelsQ, boxesQ, incidentsFor(q, `order:${code}`, isDriver), mediaQ, historyQ, custLedgerQ, codQ,
    ["admin", "manager"].includes(a.role) ? transferEnabled(q) : false,
  ]);

  const status = o.status as CStatus;
  return {
    code, status, statusVi: orderStatusVi({ ...o, status }), version: n(o.version),
    agency: { code: String(meta.agency_code), name: String(meta.agency_name) },
    originAgency: { id: n(o.origin_agency_id), code: String(meta.origin_agency_code), name: String(meta.origin_agency_name) },
    originAgencyId: n(o.origin_agency_id),
    canTransfer: transferOn && ["admin", "manager"].includes(a.role) && ["draft", "declared", "received", "checked"].includes(status) && boxes.length === 0,
    canClaimPic: ["staff", "manager"].includes(a.role) && ["received", "checking", "checked", "boxed"].includes(status) && (o.pic_user_id === null || n(o.pic_user_id) !== a.id),
    route: { code: String(meta.route_code), name: String(meta.route_name) },
    // Invariant 9 (unit 05): drivers get no customer fields at all, not even masked placeholders.
    ...(isDriver ? {} : {
      sender: owner
        ? { name: String(o.sender_name ?? ""), phone: String(o.sender_phone), address: String(o.sender_address ?? "") }
        : { name: HIDDEN_PII, phone: HIDDEN_SHORT, address: HIDDEN_SHORT },
      receiver: owner
        ? { name: String(o.receiver_name ?? ""), phone: String(o.receiver_phone ?? ""), province: String(o.receiver_province ?? ""), address: String(o.receiver_address ?? "") }
        : { name: HIDDEN_PII, phone: HIDDEN_SHORT, province: String(o.receiver_province ?? ""), address: HIDDEN_SHORT },
    }),
    international: meta.route_kind === "international",
    intl: meta.route_kind === "international" ? {
      // Drivers: not even the country (owner rule 22/11/2026: nothing about the customer).
      country: isDriver ? "" : String(o.dest_country ?? ""), countryVi: isDriver ? HIDDEN_SHORT : countryVi(o.dest_country as string | null),
      city: owner ? String(o.receiver_city ?? "") : "", postcode: owner ? String(o.receiver_postcode ?? "") : "",
      declaredValueUsd: isDriver || o.declared_value_usd === null ? null : Number(o.declared_value_usd),
      ellieTracking: (o.ellie_tracking as string) ?? null, ellieHandedAt: iso(o.ellie_handed_at), ellieReceiptMediaId: (o.ellie_receipt_media_id as string) ?? null,
    } : null,
    deliveryMode: (o.delivery_mode as string) ?? null, payer: (o.payer as string) ?? null,
    codVnd: isDriver ? 0 : n(o.cod_vnd), feeVnd: isDriver || o.fee_vnd === null ? null : n(o.fee_vnd),
    sendMode: (o.send_mode as "pickup" | "dropoff") ?? "pickup",
    specialGoods: (o.special_goods as string[]) ?? [],
    quote: o.quoted_at === null ? null : { feeVnd: isDriver ? 0 : n(o.quote_fee_vnd), note: isDriver ? null : (o.quote_note as string) ?? null, at: iso(o.quoted_at), by: (meta.quoted_name as string) ?? null, confirmedAt: iso(o.quote_confirmed_at), termsVersion: o.terms_version === null ? null : n(o.terms_version) },
    canQuote: ["manager", "staff", "admin"].includes(a.role) && status === "declared" && o.quote_confirmed_at === null,
    canDropoff: ["manager", "staff"].includes(a.role) && status === "declared" && o.send_mode === "dropoff" && o.quote_confirmed_at !== null,
    estimateVnd: blind || isDriver ? null : computeEstimateVnd(o.declared_weight_kg, meta.agency_rate_per_kg_vnd, meta.agency_min_fee_vnd, meta.rate_per_kg_vnd),
    declared: blind || !o.declared_at ? null : {
      parcels: n(o.declared_parcels), items: n(o.declared_items), weightKg: n(o.declared_weight_kg),
      // The item names are typed by the customer: never to a driver (owner rule 22/11/2026).
      itemList: isDriver ? [] : (o.declared_items_json as { name: string; qty: number; unit?: string }[]) ?? [], note: owner ? (o.declared_note as string) ?? null : null, at: iso(o.declared_at),
    },
    blind,
    consent: o.consent_at ? { at: iso(o.consent_at), policyVersion: n(o.consent_policy_version) } : null,
    checked: o.checked_at ? { parcels: n(o.checked_parcels), items: n(o.checked_items), weightKg: n(o.checked_weight_kg), at: iso(o.checked_at), weightWarning: Boolean(o.weight_warning) } : null,
    locked: Boolean(o.locked_at),
    blockReason: (o.block_reason as string) ?? null,
    cancel: o.status === "cancelled" ? { reason: isDriver ? "Đơn đã hủy" : String(o.cancel_reason ?? ""), at: iso(o.cancelled_at) } : null,
    canCancel: (a.role === "manager" && MANAGER_CANCEL.includes(String(o.status)) && boxes.every((b) => b.status === "open")) || (a.role === "admin" && OWNER_CANCEL.includes(String(o.status)) && !boxes.some((b) => b.status === "handed")),
    resolution: o.resolution ? { text: isDriver ? "Đã gỡ chặn" : String(o.resolution), by: String(meta.resolved_name ?? ""), at: iso(o.resolved_at) } : null,
    pic: (meta.pic_name as string) ?? null,
    assignee: (meta.assignee_name as string) ?? null,
    createdBy: String(meta.created_name ?? ""),
    linkExpiresAt: iso(o.link_expires_at),
    parcels, boxes, incidents, media, history, custLedger,
    custBalanceVnd: isDriver ? 0 : (o.fee_vnd === null ? 0 : n(o.fee_vnd)) - custLedger.reduce((t, l) => t + l.amountVnd, 0),
    cod,
    createdAt: iso(o.created_at)!, updatedAt: iso(o.updated_at)!,
  };
}

// forDriver: the notes and resolutions are free text typed by people, and may name the customer. Owner rule
// 22/11/2026: a driver sees nothing about the customer, so drivers get the facts (type, stage, status) only.
export async function incidentsFor(q: Queryable, subject: string, forDriver = false) {
  return (await q.query<Record<string, unknown>>(
    `select i.*, ru.name as reporter, hu.name as holder, cu.name as closer from c_incidents i
     left join staff_users ru on ru.id = i.reported_by left join staff_users hu on hu.id = i.holder_user_id left join staff_users cu on cu.id = i.closed_by
     where i.subject = $1 order by i.id`, [subject],
  )).rows.map((i) => ({
    id: n(i.id), subject: String(i.subject), type: String(i.type), status: String(i.status), note: forDriver ? "" : String(i.note), mediaId: forDriver ? null : (i.media_id as string) ?? null,
    stage: (i.stage as string) ?? null, holder: (i.holder as string) ?? null, reporter: (i.reporter as string) ?? "Hệ thống", openedAt: iso(i.opened_at)!,
    closer: (i.closer as string) ?? null, closedAt: iso(i.closed_at), resolution: forDriver ? null : (i.resolution as string) ?? null,
  }));
}

export async function codPositionFor(q: Queryable, code: string) {
  const { rows } = await q.query<{ stage: string; total: number }>("select stage, sum(amount_vnd)::bigint as total from c_ledger_cod where order_code = $1 and kind = 'cod' group by stage", [code]);
  const t = (s: string) => n(rows.find((r) => r.stage === s)?.total ?? 0);
  const collected = t("collected"), remitted = t("remitted_to_owner"), toAgency = t("paid_to_agency"), toCustomer = t("paid_to_customer");
  return { collected, remitted, toAgency, toCustomer, atPartner: collected - remitted, atOwner: remitted - toAgency, atAgency: toAgency - toCustomer };
}

/* ------------------------------------------------- warehouse check (layer 2) */

export async function startCheck(db: Db, actor: Actor, code: string) {
  db = asActor(db, actor);
  const a = staff(actor, ["staff", "manager"]);
  return run(db, a, "c.check.started", code, async (tx) => {
    const o = await loadOrder(tx, a, code, true);
    if (!staffSeesRow(a, o)) throw NOT_FOUND(); // only the staff the order is assigned to
    if (o.status !== "received") throw new ServiceError("Chỉ kiểm đơn đã về kho đại lý.");
    // From here on the customer and the staff can no longer edit; only the manager can, with a reason.
    await setOrderStatus(tx, o.code, "checking", "locked_at = now(), check_started_at = now(), check_started_by = $3", [a.id]);
    return {};
  });
}

export async function submitCheck(db: Db, actor: Actor, code: string, input: { parcels: number; items: number; weightKg: number }) {
  db = asActor(db, actor);
  const a = staff(actor, ["staff", "manager"]);
  if (![input.parcels, input.items].every((v) => Number.isInteger(v) && v >= 0) || !kgOk(input.weightKg)) throw new ServiceError("Nhập số kiện, số món (số nguyên) và cân nặng lớn hơn 0.");
  const s = await getSettings(db);
  return run(db, a, "c.check.submitted", code, async (tx) => {
    const o = await loadOrder(tx, a, code, true);
    if (!staffSeesRow(a, o)) throw NOT_FOUND();
    if (o.status !== "checking") throw new ServiceError("Bấm \"Bắt đầu kiểm\" trước.");
    // Plan 09 R6: the goods were opened and photographed before the result is saved (no check, no box, no seal).
    const inspect = n((await tx.query<{ c: number }>("select count(*)::int as c from c_media where owner = $1 and purpose = 'inspect'", [`order:${o.code}`])).rows[0].c);
    if (inspect < 1) throw new ServiceError("Chụp ít nhất 1 ảnh hàng đã mở kiểm trước khi lưu kết quả.", "photo_required");
    const dp = n(o.declared_parcels), di = n(o.declared_items), dw = n(o.declared_weight_kg);
    const diffs: string[] = [];
    if (input.parcels !== dp) diffs.push(`số kiện: khách khai ${dp}, kho đếm ${input.parcels}`);
    if (input.items !== di) diffs.push(`số món: khách khai ${di}, kho đếm ${input.items}`);
    const weightWarning = dw > 0 && (Math.abs(input.weightKg - dw) / dw) * 100 > num(s, "c_weight_tolerance_pct");
    const blocked = diffs.length > 0;
    await tx.query(
      `update c_orders set checked_parcels = $2, checked_items = $3, checked_weight_kg = $4, weight_warning = $5, checked_at = now(), checked_by = $6,
       status = $7, blocked_next = $8, block_reason = $9, version = version + 1, updated_at = now() where code = $1 and status = 'checking'`,
      [o.code, input.parcels, input.items, input.weightKg, weightWarning, a.id, blocked ? "blocked" : "checked", blocked ? "checked" : null, blocked ? `Lệch ${diffs.join("; ")}` : null],
    );
    if (blocked) {
      // Hard block (plan 4.3): the next step is locked until the manager adjusts or files an incident.
      await notify(tx, { agencyId: n(o.agency_id), kind: "blocked", subject: o.code, message: `Đơn ${o.code} bị chặn: lệch ${diffs.join("; ")}.` });
    } else if (weightWarning) {
      await notify(tx, { agencyId: n(o.agency_id), kind: "weight_warning", subject: o.code, message: `Đơn ${o.code}: cân kho ${input.weightKg} kg lệch nhiều so với khách khai ${dw} kg.` });
    }
    return { blocked, diffs, weightWarning, declared: { parcels: dp, items: di, weightKg: dw } };
  }, (r) => ({ blocked: r.blocked, diffs: r.diffs, weightWarning: r.weightWarning, counted: input }));
}

async function syncParcelsCount(tx: Queryable, orderCode: string, targetCount: number, holderUserId: number | null) {
  if (!Number.isInteger(targetCount) || targetCount < 1 || targetCount > 500) return;
  const existing = n((await tx.query<{ c: number }>("select count(*)::int as c from c_parcels where order_code = $1", [orderCode])).rows[0].c);
  // Fewer parcels than labels (audit 21/11/2026): the extra labels are dropped with their current holder, so no
  // phantom parcel stays "with" someone. Their past moves stay in c_custody_moves.
  for (let i = existing; i > targetCount; i--) {
    const pCode = parcelCode(orderCode, i);
    await tx.query("delete from c_custody where subject = $1", [`parcel:${pCode}`]);
    await tx.query("delete from c_parcels where order_code = $1 and seq = $2", [orderCode, i]);
  }
  for (let i = existing + 1; i <= targetCount; i++) {
    const pCode = parcelCode(orderCode, i);
    await tx.query("insert into c_parcels (code, order_code, seq) values ($1,$2,$3) on conflict do nothing", [pCode, orderCode, i]);
    if (holderUserId) {
      await setCustody(tx, `parcel:${pCode}`, { kind: "user", userId: holderUserId }, { reason: "check_adjusted" });
    }
  }
}

// Manager unblocks: confirms the adjusted numbers (with a reason) or points to an incident report.
export async function resolveBlock(db: Db, actor: Actor, code: string, input: { mode: "approve" | "incident"; reason: string; incidentId?: number }) {
  db = asActor(db, actor);
  const a = staff(actor, ["manager", "admin"]);
  const reason = clean(input.reason);
  if (!reason) throw new ServiceError("Ghi lý do.");
  return run(db, a, "c.order.unblocked", code, async (tx) => {
    const o = await loadOrder(tx, a, code, true);
    if (o.status !== "blocked") throw new ServiceError("Đơn không bị chặn.");
    if (await orderHasHeldBox(tx, o.code)) throw new ServiceError("Đơn có thùng thiếu đang bị giữ: chờ chủ hệ thống xác nhận thùng hoặc giải quyết sự cố của thùng.");
    if (input.mode === "incident") {
      const inc = await tx.query("select 1 from c_incidents where id = $1 and subject = $2", [Number(input.incidentId), `order:${o.code}`]);
      if (!inc.rows.length) throw new ServiceError("Chọn phiếu sự cố của đơn này.");
    }
    if (o.checked_parcels !== null && n(o.checked_parcels) > 0) {
      await syncParcelsCount(tx, o.code, n(o.checked_parcels), o.pic_user_id ? n(o.pic_user_id) : a.id);
    }
    const text = input.mode === "incident" ? `Theo phiếu sự cố #${input.incidentId}: ${reason}` : `Xác nhận điều chỉnh: ${reason}`;
    await setOrderStatus(tx, o.code, String(o.blocked_next ?? "checked"), "blocked_next = null, resolution = $3, resolved_by = $4, resolved_at = now()", [text, a.id]);
    await notifyOrderPeople(tx, [o.code], [a.id], "released", (c) => `Đơn ${c} hết bị chặn: ${text}. Làm tiếp bước sau.`);
    // A pickup shortage approved after the driver already handed the parcels he had to the warehouse.
    if (o.blocked_next === "picked_up" && (await receiveIfAllTakenInAgency(tx, o.code))) return { next: "received", text };
    return { next: String(o.blocked_next ?? "checked"), text };
  }, (r) => r);
}

/* ------------------------------------------------------------- cancel (H1.4) */

// Agency manager: until the order is boxed (only open boxes may hold it; it is taken out).
// System owner: until the transit handover (trip -> partner). A reason is always required and is
// kept on the order and in the audit log.
const MANAGER_CANCEL = ["draft", "declared", "picked_up", "received", "checking", "blocked", "checked"];
const OWNER_CANCEL = [...MANAGER_CANCEL, "boxed", "in_trip"];

export async function cancelOrder(db: Db, actor: Actor, code: string, reasonRaw: string) {
  db = asActor(db, actor);
  const a = staff(actor, ["manager", "admin"]);
  const reason = clean(reasonRaw);
  if (!reason) throw new ServiceError("Ghi lý do hủy đơn.");
  return run(db, a, "c.order.cancelled", normalizeOrderCode(code), async (tx) => {
    // Lock the order's boxes first (same order as addToBox: box, then order). Unlocked, a seal at the same moment
    // counted the order in the box while this removed it: a sealed box with nothing on record (red team 17/12/2026).
    await tx.query("select code from c_boxes where code in (select box_code from c_box_items where order_code = $1) order by code for update", [normalizeOrderCode(code)]);
    const o = await loadOrder(tx, a, normalizeOrderCode(code), true);
    if (o.status === "cancelled") throw new ServiceError("Đơn đã hủy.");
    const boxes = (await tx.query<{ box_code: string; status: string }>(
      "select i.box_code, b.status from c_box_items i join c_boxes b on b.code = i.box_code where i.order_code = $1", [o.code],
    )).rows;
    const closedBox = boxes.some((b) => b.status !== "open");
    if (a.role === "manager") {
      if (!MANAGER_CANCEL.includes(o.status) || closedBox) throw new ServiceError("Đơn đã đóng thùng: chỉ chủ hệ thống hủy được (trước khi bàn giao trung chuyển).", "forbidden");
    } else if (!OWNER_CANCEL.includes(o.status) || boxes.some((b) => b.status === "handed")) {
      throw new ServiceError("Đơn đã bàn giao trung chuyển hoặc đã đóng, không hủy được.");
    }
    // Take the order out of boxes still open; sealed / loaded boxes keep it physically (noted in the log).
    const removed = (await tx.query<{ box_code: string }>(
      "delete from c_box_items i using c_boxes b where b.code = i.box_code and i.order_code = $1 and b.status = 'open' returning i.box_code", [o.code],
    )).rows.map((r) => r.box_code);
    const stillIn = boxes.filter((b) => b.status !== "open").map((b) => b.box_code);
    await setOrderStatus(tx, o.code, "cancelled", "cancel_reason = $3, cancelled_at = now(), cancelled_by = $4, blocked_next = null", [reason, a.id]);
    await refreshCodSettled(tx, o.code);
    await notify(tx, { agencyId: n(o.agency_id), kind: "cancelled", subject: o.code, message: `Đơn ${o.code} đã hủy: ${reason}.${stillIn.length ? ` Còn trong thùng ${stillIn.join(", ")}, cần lấy ra.` : ""}` });
    return { from: String(o.status), reason, removedFrom: removed, stillInBoxes: stillIn };
  }, (r) => r);
}

const EDITABLE_FIELDS: Record<string, "text" | "int" | "kg" | "mode" | "payer"> = {
  receiver_name: "text", receiver_phone: "text", receiver_province: "text", receiver_address: "text",
  delivery_mode: "mode", payer: "payer", cod_vnd: "int", fee_vnd: "int",
  checked_parcels: "int", checked_items: "int", checked_weight_kg: "kg",
};

const NON_OWNER_PII_FIELDS = new Set(["receiver_name", "receiver_phone", "receiver_address"]);

// Manager / owner edit after lock. Every change keeps who, when, old value, new value and why.
export async function editOrder(db: Db, actor: Actor, code: string, version: number, changes: Record<string, string>, reasonRaw: string) {
  db = asActor(db, actor);
  const a = staff(actor, ["manager", "admin"]);
  const owner = isOwner(a);
  const reason = clean(reasonRaw);
  if (!reason) throw new ServiceError("Ghi lý do sửa.");
  return run(db, a, "c.order.edited", code, async (tx) => {
    const o = await loadOrder(tx, a, code, true);
    if (["delivered", "refused", "cancelled"].includes(o.status)) throw new ServiceError("Đơn đã đóng.");
    if (n(o.version) !== Number(version)) throw new ServiceError("Đơn vừa được người khác cập nhật. Tải lại trang rồi sửa lại.", "conflict");
    const out: { field: string; from: unknown; to: unknown }[] = [];
    // Unit 10a (M4): a non-owner's receiver change after checking started waits for the owner (c_pii_pending).
    const held: { field: string; from: unknown; to: unknown }[] = [];
    const holdReceiver = !owner && Boolean(o.locked_at);
    const sets: string[] = [];
    const args: unknown[] = [o.code];
    let newCheckedParcels: number | null = null;
    for (const [field, raw] of Object.entries(changes)) {
      const type = Object.hasOwn(EDITABLE_FIELDS, field) ? EDITABLE_FIELDS[field] : undefined; // "constructor" is not a field
      if (!type) throw new ServiceError(`Không sửa được trường ${field}.`);
      let v: unknown;
      if (type === "text") { v = clean(raw); if (!v) throw new ServiceError("Giá trị trống."); }
      else if (type === "int") { v = Number(raw); if (!Number.isInteger(v) || (v as number) < 0 || (v as number) > MAX_VND) throw new ServiceError("Phải là số nguyên không âm, không quá 2 tỷ."); }
      else if (type === "kg") { v = Number(raw); if (!kgOk(v)) throw new ServiceError("Cân nặng từ 0,01 kg đến dưới 10.000 kg."); }
      else if (type === "mode") { if (raw !== "door" && raw !== "depot") throw new ServiceError("Cách giao không hợp lệ."); v = raw; }
      else { if (raw !== "sender" && raw !== "receiver") throw new ServiceError("Người trả cước không hợp lệ."); v = raw; }
      if (field.startsWith("checked_") && !o.checked_at) throw new ServiceError("Đơn chưa kiểm.");
      if (field === "checked_parcels") {
        if ((v as number) < 1 || (v as number) > 500) throw new ServiceError("Số kiện từ 1 đến 500.");
        const inBoxes = n((await tx.query<{ t: number }>("select coalesce(sum(parcels),0)::int as t from c_box_items where order_code = $1", [o.code])).rows[0].t);
        if ((v as number) < inBoxes) throw new ServiceError(`Đã có ${inBoxes} kiện trong thùng, không giảm dưới số đó.`);
        // A sealed box already left with the count it was given: more parcels now would strand the order (red team 17/12/2026).
        const sealed = (await tx.query("select 1 from c_box_items i join c_boxes b on b.code = i.box_code where i.order_code = $1 and b.status <> 'open' limit 1", [o.code])).rows.length > 0;
        if (sealed && (v as number) > n(o.checked_parcels)) throw new ServiceError("Đơn đã có thùng niêm phong, không tăng số kiện được. Lập sự cố nếu thực tế có thêm kiện.");
        newCheckedParcels = v as number;
      }
      // Security: for non-owners updating hidden receiver PII, never skip on equality — prevents exact-match PII oracle probing!
      if ((owner || !NON_OWNER_PII_FIELDS.has(field)) && String(o[field] ?? "") === String(v)) continue;
      if (holdReceiver && NON_OWNER_PII_FIELDS.has(field)) { held.push({ field, from: o[field] ?? null, to: v }); continue; }
      out.push({ field, from: o[field] ?? null, to: v });
      args.push(v);
      sets.push(`${field} = $${args.length}`);
    }
    if (!out.length && !held.length) throw new ServiceError("Không có gì thay đổi.");
    let pending: (typeof held[number] & { ref?: string })[] = [];
    if (held.length) {
      if ((await tx.query("select 1 from c_pii_pending where order_code = $1 and decided_at is null", [o.code])).rows.length) {
        throw new ServiceError("Đơn đã có thay đổi người nhận đang chờ chủ hệ thống duyệt. Chờ duyệt xong rồi sửa tiếp.", "conflict");
      }
      pending = await setPiiAside(tx, o.code, held);
      await tx.query("insert into c_pii_pending (order_code, changes, reason, requested_by) values ($1,$2,$3,$4)", [o.code, JSON.stringify(pending), reason, a.id]);
      await notifyOwners(tx, "pii_pending", o.code, `Đơn ${o.code}: ${a.name} xin đổi thông tin người nhận sau khi kho đã kiểm. Mở đơn để duyệt hoặc từ chối.`);
    }
    if (out.length) await tx.query(`update c_orders set ${sets.join(", ")}, version = version + 1, updated_at = now() where code = $1`, args);
    // A new browser proves it is the customer's by typing the receiver's phone (verifyLinkDevice). Once someone
    // other than the owner changed that phone, they would know the answer: close that door for this link
    // (browsers the customer already used keep working; the owner can issue a new link). Audit 22/11/2026.
    if (!owner && out.some((c) => c.field === "receiver_phone")) {
      await tx.query("update c_orders set link_verify_fails = $2 where code = $1", [o.code, LINK_VERIFY_MAX_FAILS]);
    }
    if (newCheckedParcels && newCheckedParcels > 0) {
      await syncParcelsCount(tx, o.code, newCheckedParcels, o.pic_user_id ? n(o.pic_user_id) : a.id);
      await refreshOrderBoxStatus(tx, o.code);
    }
    return { changes: await setPiiAside(tx, o.code, out), ...(pending.length ? { pending } : {}), reason };
  }, (r) => r);
}

async function notifyOwners(tx: Queryable, kind: string, subject: string, message: string) {
  const owners = (await tx.query<{ id: number }>("select id from staff_users where role = 'admin' and active")).rows;
  await notifyMany(tx, owners.map((u) => ({ userId: n(u.id), kind, subject, message })));
}

type PendingChange = { field: string; from: unknown; to: unknown; ref?: string };

// Unit 10a (M4): the open receiver change of an order. The owner sees the values (from c_pii_history); a manager only
// which fields wait. Others: nothing.
export async function pendingPiiChange(q: Queryable, actor: StaffActor, code: string) {
  q = asActor(q, actor);
  if (actor.role !== "admin" && actor.role !== "manager") return null;
  const p = (await q.query<{ id: number; changes: PendingChange[]; reason: string; created_at: unknown; by: string }>(
    `select p.id, p.changes, p.reason, p.created_at, u.name as by from c_pii_pending p join staff_users u on u.id = p.requested_by
      where p.order_code = $1 and p.decided_at is null`, [code],
  )).rows[0];
  if (!p) return null;
  const base = { id: n(p.id), by: p.by, at: iso(p.created_at), reason: p.reason, fields: p.changes.map((c) => c.field) };
  if (actor.role !== "admin") return { ...base, changes: null };
  const detail = [{ changes: p.changes as unknown as Record<string, unknown>[] }];
  await restorePiiRefs(q, detail);
  return { ...base, changes: detail[0].changes as unknown as PendingChange[] };
}

export async function decidePiiChange(db: Db, actor: Actor, code: string, approve: boolean) {
  db = asActor(db, actor);
  const a = staff(actor, ["admin"]);
  return run(db, a, approve ? "c.order.pii_change_approved" : "c.order.pii_change_rejected", code, async (tx) => {
    const o = await loadOrder(tx, a, code, true);
    const p = (await tx.query<{ id: number; changes: PendingChange[]; requested_by: number }>(
      "select id, changes, requested_by from c_pii_pending where order_code = $1 and decided_at is null for update", [o.code],
    )).rows[0];
    if (!p) throw new ServiceError("Không có thay đổi nào chờ duyệt.", "not_found");
    if (approve) {
      if (["delivered", "refused", "cancelled"].includes(o.status) || o.erased_at) throw new ServiceError("Đơn đã đóng, không áp dụng được. Bấm Từ chối để đóng yêu cầu.");
      const refs = p.changes.map((c) => c.ref).filter((r): r is string => typeof r === "string");
      const vals = (await tx.query<{ field: string; from_value: unknown; to_value: unknown }>("select field, from_value, to_value from c_pii_history where ref = any($1::text[])", [refs])).rows
        .filter((v) => NON_OWNER_PII_FIELDS.has(v.field));
      // The order was edited since the request (e.g. by the owner directly): approving would silently undo that edit.
      if (vals.some((v) => String(o[v.field] ?? "") !== String(v.from_value ?? ""))) {
        throw new ServiceError("Thông tin người nhận đã đổi sau khi có yêu cầu này. Bấm Từ chối, rồi nhờ quản lý xin lại nếu vẫn cần.", "conflict");
      }
      if (vals.length) {
        await tx.query(`update c_orders set ${vals.map((v, i) => `${v.field} = $${i + 2}`).join(", ")}, version = version + 1, updated_at = now() where code = $1`,
          [o.code, ...vals.map((v) => String(v.to_value ?? ""))]);
      }
      // The requester knows the new receiver phone: close the link's phone check, as for a direct change (22/11/2026).
      if (vals.some((v) => v.field === "receiver_phone")) await tx.query("update c_orders set link_verify_fails = $2 where code = $1", [o.code, LINK_VERIFY_MAX_FAILS]);
    }
    await tx.query("update c_pii_pending set decided_by = $2, decided_at = now(), outcome = $3 where id = $1", [p.id, a.id, approve ? "approved" : "rejected"]);
    await notifyMany(tx, [{ userId: n(p.requested_by), kind: "pii_decided", subject: o.code, message: `Đơn ${o.code}: chủ hệ thống đã ${approve ? "duyệt" : "từ chối"} thay đổi người nhận.` }]);
    return { changes: p.changes, requestedBy: n(p.requested_by) };
  }, (r) => r);
}

// opId: the money ledgers cannot be edited or deleted, so a lost reply on a weak network must never
// write the amount twice (security review 20/11/2026). The screen sends one id per button press.
export async function recordCustomerPayment(db: Db, actor: Actor, code: string, input: { amountVnd: number; method: string; note: string }, opId?: string) {
  db = asActor(db, actor);
  const a = staff(actor, ["manager", "admin"]);
  if (!Number.isInteger(input.amountVnd) || input.amountVnd === 0 || Math.abs(input.amountVnd) > MAX_VND) throw new ServiceError(`Số tiền phải là số nguyên khác 0, tối đa ${vndText(MAX_VND)}.`);
  const method = clean(input.method, 60);
  if (!method) throw new ServiceError("Ghi hình thức thu.");
  return run(db, a, "c.ledger.customer", code, async (tx) => {
    const o = await loadOrder(tx, a, code, true); // locked: a refund is checked against what was paid
    if (!(await claimClientOp(tx, a.id, opId, "ledger_customer"))) return { amountVnd: input.amountVnd, replayed: true };
    if (input.amountVnd < 0) {
      // Rows are permanent, so a refund needs a reason and can never take more back than was paid (review 2026-12-05).
      if (!clean(input.note)) throw new ServiceError("Ghi lý do khi hoàn tiền (số âm).");
      const paid = n((await tx.query<{ t: number }>("select coalesce(sum(amount_vnd), 0)::bigint as t from c_ledger_customer where order_code = $1", [o.code])).rows[0].t);
      if (paid + input.amountVnd < 0) throw new ServiceError(`Chỉ hoàn được tối đa ${vndText(paid)} (số đã thu).`);
    }
    await tx.query("insert into c_ledger_customer (order_code, agency_id, amount_vnd, method, note, recorded_by) values ($1,$2,$3,$4,$5,$6)", [o.code, n(o.agency_id), input.amountVnd, method, clean(input.note) || null, a.id]);
    return { amountVnd: input.amountVnd, replayed: false };
  }, (r) => r);
}

export async function logOrderView(db: Queryable, actor: StaffActor, code: string) {
  db = asActor(db, actor);
  await audit(db, actor, "order.viewed", code, "success", { area: "consolidation" });
}

// Unit 10a (M6): who looked at a list of orders, which page and filter, how many rows; a typed term only as a keyed hash.
export async function logListView(db: Queryable, actor: StaffActor, list: string, detail: { page: number; status?: string; rows: number; term?: string }) {
  db = asActor(db, actor);
  const { term, ...rest } = detail;
  await audit(db, actor, "c.list.viewed", null, "success", { list, ...rest, ...(term ? { termKey: termKey("q", term) } : {}) });
}

// Unit 09 (Q3): the owner turns transfer on in /ops/settings; C_TRANSFER_ENABLED=0 is a hard off-switch for ops.
export async function transferEnabled(q: Queryable): Promise<boolean> {
  if (process.env.C_TRANSFER_ENABLED === "0") return false;
  return num(await getSettings(q), "c_transfer_enabled") === 1;
}

// Transfer an unboxed order to another active agency while keeping origin_agency_id intact (spec 5.4).
export async function transferOrderAgency(db: Db, actor: Actor, rawCode: string, input: { toAgencyId: number; reason: string }) {
  db = asActor(db, actor);
  const a = staff(actor, ["manager", "admin"]);
  if (!(await transferEnabled(db))) throw new ServiceError("Điều chuyển đại lý chưa được bật.");
  const reason = clean(input.reason);
  if (!reason) throw new ServiceError("Ghi lý do điều chuyển.");
  const toAgencyId = Number(input.toAgencyId);
  if (!Number.isInteger(toAgencyId) || toAgencyId <= 0) throw new ServiceError("Chọn đại lý nhận xử lý.");
  const code = normalizeOrderCode(rawCode);

  return run(db, a, "c.order.transferred", code, async (tx) => {
    const o = await loadOrder(tx, a, code, true);
    if (String(o.status) === "picked_up") {
      throw new ServiceError("Đơn đang trên xe tài xế lấy hàng; hãy hoàn tất bàn giao về kho đại lý trước khi điều chuyển.");
    }
    if (!["draft", "declared", "received", "checked"].includes(String(o.status))) {
      throw new ServiceError("Chỉ điều chuyển được đơn trước khi đóng thùng.");
    }
    const inBoxes = (await tx.query("select 1 from c_box_items where order_code = $1", [o.code])).rows.length;
    if (inBoxes > 0) throw new ServiceError("Đơn đã đóng vào thùng, hãy lấy ra khỏi thùng trước khi điều chuyển đại lý.");
    const pendingHo = (await tx.query(
      `select 1 from c_handover_items i
       join c_handovers h on h.id = i.handover_id
       join c_parcels p on i.subject = 'parcel:' || p.code
       where p.order_code = $1 and h.status = 'pending'`,
      [o.code],
    )).rows.length;
    if (pendingHo > 0) throw new ServiceError("Đơn có kiện đang chờ xác nhận bàn giao, hãy hoàn tất hoặc hủy bàn giao trước khi điều chuyển.");
    if (toAgencyId === n(o.agency_id)) throw new ServiceError("Đơn đang thuộc đại lý này.");

    const toAg = (await tx.query<{ code: string; name: string }>("select code, name from agencies where id = $1 and active", [toAgencyId])).rows[0];
    if (!toAg) throw new ServiceError("Đại lý nhận không hợp lệ hoặc đã ngưng hoạt động.");
    const fromAg = (await tx.query<{ code: string }>("select code from agencies where id = $1", [n(o.agency_id)])).rows[0];
    const originAg = (await tx.query<{ code: string }>("select code from agencies where id = $1", [n(o.origin_agency_id)])).rows[0];

    // Through pf_move_order (migration 028): the new row may be invisible to the writer, which a plain update refuses.
    await tx.query("select pf_move_order($1, $2)", [o.code, toAgencyId]);
    // Preserve unbroken append-only c_custody_moves trail: assign parcels to destination agency's active manager/staff (or actor).
    if (["received", "checked"].includes(String(o.status))) {
      const destHolder = (await tx.query<{ id: number }>(
        "select id from staff_users where agency_id = $1 and active and role in ('manager','staff') order by case when role = 'manager' then 0 else 1 end, id limit 1",
        [toAgencyId],
      )).rows[0];
      const nextHolderId = destHolder ? n(destHolder.id) : a.id;
      const parcels = (await tx.query<{ code: string }>("select code from c_parcels where order_code = $1 order by seq", [o.code])).rows;
      for (const p of parcels) {
        await setCustody(tx, `parcel:${p.code}`, { kind: "user", userId: nextHolderId }, { reason: "agency_transfer" });
      }
    }
    // Each active manager of the target agency; code, agency codes and reason only (no customer fields).
    const managers = (await tx.query<{ id: number }>("select id from staff_users where agency_id = $1 and active and role = 'manager'", [toAgencyId])).rows;
    await notifyMany(tx, managers.map((m) => ({
      userId: n(m.id),
      kind: "transferred",
      subject: o.code,
      message: `Đơn ${o.code} (gốc ĐL ${originAg.code}) được điều chuyển từ ĐL ${fromAg.code} sang đại lý bạn: ${reason}.`,
    })));
    return { fromAgencyCode: fromAg.code, toAgencyCode: toAg.code, originAgencyCode: originAg.code, reason };
  }, (r) => r);
}

// Unit 09: the origin agency's manager keeps a read-only view of an order it handed to another agency: code,
// status, agencies and money only. No customer fields, parcels, photos, custody or history.
export async function transferredOrderSummary(q: Queryable, actor: Actor, rawCode: string) {
  q = asActor(q, actor);
  const a = staff(actor, ["manager"]);
  const code = normalizeOrderCode(rawCode);
  const o = (await q.query<Record<string, unknown>>(
    `select o.code, o.status, o.quoted_at, o.quote_confirmed_at, o.send_mode, o.fee_vnd, o.cod_vnd, o.agency_id, o.origin_agency_id,
       ag.code as agency_code, ag.name as agency_name, og.code as origin_code, og.name as origin_name,
       (select coalesce(sum(amount_vnd),0)::bigint from c_ledger_customer l where l.order_code = o.code) as paid
     from c_orders o join agencies ag on ag.id = o.agency_id join agencies og on og.id = o.origin_agency_id
     where o.code = $1 and o.origin_agency_id = $2 and o.agency_id <> $2`,
    [code, a.agencyId ?? -1],
  )).rows[0];
  if (!o) throw NOT_FOUND();
  const t = (await q.query<{ at: unknown; detail: Record<string, unknown> }>(
    "select at, detail from audit_log where order_code = $1 and action = 'c.order.transferred' and outcome = 'success' order by id desc limit 1", [code],
  )).rows[0];
  await logOrderView(q, a, code);
  return {
    code, status: String(o.status) as CStatus, statusVi: orderStatusVi({ ...o, status: o.status as CStatus }),
    agency: { code: String(o.agency_code), name: String(o.agency_name) },
    originAgency: { code: String(o.origin_code), name: String(o.origin_name) },
    feeVnd: o.fee_vnd === null ? null : n(o.fee_vnd), codVnd: n(o.cod_vnd ?? 0), custPaidVnd: n(o.paid),
    transfer: t ? { at: iso(t.at)!, reason: String(t.detail?.reason ?? ""), from: String(t.detail?.fromAgencyCode ?? "") } : null,
  };
}

// SPX Scan-to-Own inside the same agency warehouse: staff scans a parcel/order to claim PIC custody (spec 3).
export async function claimOrderPic(db: Db, actor: Actor, rawCode: string) {
  db = asActor(db, actor);
  const a = staff(actor, ["staff", "manager"]);
  const code = normalizeOrderCode(rawCode).replace(/-P\d+$/i, "");
  return run(db, a, "c.order.pic_claimed", code, async (tx) => {
    const o = await loadOrder(tx, a, code, true);
    if (a.role === "staff" && o.assigned_user_id !== null && o.assigned_user_id !== undefined && n(o.assigned_user_id) !== a.id) {
      throw NOT_FOUND();
    }
    if (!["received", "checking", "checked", "boxed"].includes(String(o.status))) {
      throw new ServiceError("Chỉ nhận phụ trách (Scan-to-Own) với đơn đang xử lý tại kho.");
    }
    if (o.pic_user_id !== null && n(o.pic_user_id) === a.id) {
      throw new ServiceError("Bạn đang là người phụ trách đơn này.");
    }
    const prevPic = o.pic_user_id !== null
      ? (await tx.query<{ name: string }>("select name from staff_users where id = $1", [n(o.pic_user_id)])).rows[0]?.name ?? null
      : null;

    await tx.query("update c_orders set pic_user_id = $2, version = version + 1, updated_at = now() where code = $1", [o.code, a.id]);
    const parcels = (await tx.query<{ code: string }>("select code from c_parcels where order_code = $1", [o.code])).rows;
    for (const p of parcels) {
      const c = await custodyOf(tx, `parcel:${p.code}`);
      if (!c || (c.kind === "user" && c.agencyId === n(o.agency_id))) {
        await setCustody(tx, `parcel:${p.code}`, { kind: "user", userId: a.id }, { reason: "scan_to_own" });
      }
    }
    return { orderCode: o.code, fromPic: prevPic, toPic: a.name };
  }, (r) => r);
}

export { NOT_FOUND };
