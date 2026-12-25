import { randomFillSync } from "node:crypto";
import { computeQuote, type PricingConfig, type Quote, type Tier } from "@/lib/pricing";
import {
  INCIDENT_TYPES, deriveLabel, dispatchChecks, finalizeBlockers, paymentState, priceIsFinal,
  type PaymentState, type QuoteState, type Stage,
} from "@/lib/lifecycle";
import { generateOrderCode, isValidOrderCode, normalizeOrderCode } from "@/lib/orderCode";
import { isPlausibleEmail, isPlausibleIntlPhone, isPlausibleVnPhone, normalizeVnPhone } from "@/lib/phone";
import type { OrderLabel } from "@/lib/status";
import { ServiceError, audit, requireRole, type Actor, type StaffActor } from "./audit";
import { getSettings, num, type Db, type Queryable, asActor } from "./db";

/* ------------------------------------------------------------------ types */

export type ParcelInput = { kg: number; l: number; w: number; h: number };
export type ItemInput = { name: string; categoryId: number; qty: number; declaredValueVnd: number };
export type PersonInput = { name: string; phone: string; email: string; address: string; postal?: string };
export type CreateOrderInput = {
  countryCode: string;
  parcels: ParcelInput[];
  items: ItemInput[];
  sender: PersonInput;
  recipient: PersonInput;
  acceptedTerms: boolean;
};

export type QuoteView = Quote & { kind: "estimate" | "official"; createdAt: string };

export type OrderDetail = {
  code: string;
  version: number;
  createdAt: string;
  updatedAt: string;
  stage: Stage;
  quoteState: QuoteState;
  label: OrderLabel;
  hasProblem: boolean;
  country: { code: string; nameVi: string; nameEn: string };
  sender: { name: string; phone: string; email: string; address: string };
  recipient: { name: string; phone: string; email: string; address: string; postal: string };
  parcels: { id: number; seq: number; declared: ParcelInput; actual: ParcelInput | null }[];
  items: { id: number; name: string; categoryVi: string | null; qty: number; declaredValueVnd: number; result: string | null; actualQty: number | null; note: string | null }[];
  extras: { id: number; name: string; qty: number }[];
  estimate: QuoteView | null;
  official: QuoteView | null;
  priceVnd: number | null;
  paidVnd: number;
  paymentState: PaymentState;
  payments: { id: number; amountVnd: number; method: string; reference: string | null; kind: string; reason: string | null; by: string; at: string }[];
  incidents: { id: number; type: string; typeVi: string; blocking: boolean; status: string; reason: string; openedBy: string | null; openedAt: string; closedBy: string | null; closedAt: string | null; resolution: string | null }[];
  media: { id: string; kind: "photo" | "video"; step: string; mime: string; sizeBytes: number; by: string; at: string }[];
  receivedParcelCount: number | null;
  receiveNote: string | null;
  rejectReason: string | null;
  cancelReason: string | null;
  confirmationVerifiedAt: string | null;
  carrier: string | null;
  tracking: string | null;
  times: { received: string | null; inspection: string | null; processed: string | null; dispatched: string | null; completed: string | null; cancelled: string | null };
  finalizeBlockers: string[];
  dispatchChecks: [string, boolean][];
  minPackVideos: number;
};

export type OrderRow = {
  code: string;
  createdAt: string;
  updatedAt: string;
  senderName: string;
  senderPhone: string;
  countryVi: string;
  stage: Stage;
  label: OrderLabel;
  hasProblem: boolean;
  parcelCount: number;
  priceVnd: number | null;
  paidVnd: number;
};

/* --------------------------------------------------------------- helpers */

const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));
const isoOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : iso(v));
const n = (v: unknown): number => Number(v);

function cleanText(v: unknown, max = 500): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

function positive(v: unknown): boolean {
  return typeof v === "number" && Number.isFinite(v) && v > 0;
}

export async function getPricingConfig(q: Queryable, countryCode: string): Promise<PricingConfig | null> {
  const c = await q.query<{ min_price_vnd: number; active: boolean }>("select min_price_vnd, active from countries where code = $1", [countryCode]);
  if (c.rows.length === 0 || !c.rows[0].active) return null;
  const tiers = await q.query<{ from_half_kg: number; to_half_kg: number | null; per_kg_vnd: number }>(
    "select from_half_kg, to_half_kg, per_kg_vnd from rate_tiers where country_code = $1 order by from_half_kg",
    [countryCode],
  );
  if (tiers.rows.length === 0) return null;
  const s = await getSettings(q);
  return {
    divisor: num(s, "volumetric_divisor"),
    minPriceVnd: n(c.rows[0].min_price_vnd),
    packagingFeeVnd: num(s, "packaging_fee_vnd"),
    tiers: tiers.rows.map((t): Tier => ({ fromHalfKg: n(t.from_half_kg), toHalfKg: t.to_half_kg === null ? null : n(t.to_half_kg), perKgVnd: n(t.per_kg_vnd) })),
  };
}

export type CountryOption = { code: string; nameVi: string; nameEn: string; pricing: PricingConfig | null };

export async function listCountryOptions(q: Queryable): Promise<CountryOption[]> {
  const { rows } = await q.query<{ code: string; name_vi: string; name_en: string }>("select code, name_vi, name_en from countries where active order by name_vi");
  const out: CountryOption[] = [];
  for (const r of rows) out.push({ code: r.code, nameVi: r.name_vi, nameEn: r.name_en, pricing: await getPricingConfig(q, r.code) });
  return out;
}

export async function listCategories(q: Queryable, includeInactive = false) {
  const { rows } = await q.query<{ id: number; name_vi: string; name_en: string; active: boolean }>(
    `select id, name_vi, name_en, active from categories ${includeInactive ? "" : "where active"} order by id`,
  );
  return rows.map((r) => ({ id: n(r.id), nameVi: r.name_vi, nameEn: r.name_en, active: r.active }));
}

async function insertQuote(q: Queryable, code: string, kind: "estimate" | "official", quote: Quote, config: PricingConfig) {
  await q.query(
    `insert into quotes (order_code, kind, billable_half_kg, per_kg_vnd, min_price_vnd, packaging_fee_vnd, base_vnd, total_vnd, snapshot)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [code, kind, quote.billableHalfKg, quote.perKgVnd, quote.minPriceVnd, quote.packagingFeeVnd, quote.baseVnd, quote.totalVnd, JSON.stringify({ config, quote })],
  );
}

type OrderRowDb = {
  code: string; version: number; stage: Stage; quote_state: QuoteState; country_code: string;
  received_parcel_count: number | null;
};

async function loadForUpdate(q: Queryable, code: string): Promise<OrderRowDb> {
  const { rows } = await q.query<OrderRowDb>("select code, version, stage, quote_state, country_code, received_parcel_count from orders where code = $1", [code]);
  if (rows.length === 0) throw new ServiceError("Không tìm thấy đơn.", "not_found");
  return rows[0];
}

// Optimistic locking (C-11): the change applies only if nobody else changed the order since it was loaded.
async function bump(q: Queryable, code: string, expectedVersion: number | undefined, sets = "", params: unknown[] = []) {
  const args: unknown[] = [code, ...params];
  let where = "code = $1";
  if (expectedVersion !== undefined) {
    args.push(expectedVersion);
    where += ` and version = $${args.length}`;
  }
  const { rows } = await q.query(
    `update orders set version = version + 1, updated_at = now()${sets ? `, ${sets}` : ""} where ${where} returning version`,
    args,
  );
  if (rows.length === 0) throw new ServiceError("Đơn vừa được người khác cập nhật. Hãy tải lại trang rồi làm lại.", "conflict");
}

async function failure(db: Db, actor: Actor, action: string, code: string | null, err: unknown) {
  if (err instanceof ServiceError) await audit(db, actor, action, code, "failure", { reason: err.message });
}

// Runs an operation in one transaction with its audit entry; failures are logged separately (N-03 c).
async function run<T>(db: Db, actor: Actor, action: string, code: string | null, fn: (tx: Queryable) => Promise<T>, detail: (r: T) => Record<string, unknown> = () => ({})): Promise<T> {
  try {
    return await db.transaction(async (tx) => {
      const result = await fn(tx);
      await audit(tx, actor, action, code, "success", detail(result));
      return result;
    });
  } catch (err) {
    await failure(db, actor, action, code, err);
    throw err;
  }
}

async function counts(q: Queryable, code: string) {
  const { rows } = await q.query<{ items_total: number; items_done: number; parcels_total: number; parcels_measured: number; pack_videos: number; blocking: number; open_incidents: number; paid: number }>(
    `select
      (select count(*)::int from items where order_code = $1) as items_total,
      (select count(*)::int from items where order_code = $1 and result is not null) as items_done,
      (select count(*)::int from parcels where order_code = $1) as parcels_total,
      (select count(*)::int from parcels where order_code = $1 and actual_kg is not null and actual_l is not null and actual_w is not null and actual_h is not null) as parcels_measured,
      (select count(*)::int from media where order_code = $1 and kind = 'video' and step = 'pack' and deleted_at is null) as pack_videos,
      (select count(*)::int from incidents where order_code = $1 and status = 'open' and blocking) as blocking,
      (select count(*)::int from incidents where order_code = $1 and status = 'open') as open_incidents,
      (select coalesce(sum(amount_vnd), 0)::bigint from payments where order_code = $1) as paid`,
    [code],
  );
  const r = rows[0];
  return {
    itemsTotal: n(r.items_total), itemsDone: n(r.items_done), parcelsTotal: n(r.parcels_total), parcelsMeasured: n(r.parcels_measured),
    packVideos: n(r.pack_videos), blocking: n(r.blocking), openIncidents: n(r.open_incidents), paid: n(r.paid),
  };
}

async function latestQuote(q: Queryable, code: string, kind: "estimate" | "official") {
  const { rows } = await q.query<{ total_vnd: number }>(
    "select total_vnd from quotes where order_code = $1 and kind = $2 order by id desc limit 1",
    [code, kind],
  );
  return rows.length ? n(rows[0].total_vnd) : null;
}

/* ---------------------------------------------------------- create order */

export function validateCreateInput(input: CreateOrderInput): string[] {
  const errors: string[] = [];
  if (!input.acceptedTerms) errors.push("Cần đồng ý điều khoản.");
  if (!input.countryCode) errors.push("Chưa chọn nước nhận.");
  if (!Array.isArray(input.parcels) || input.parcels.length < 1 || input.parcels.length > 20) errors.push("Số kiện phải từ 1 đến 20.");
  else if (input.parcels.some((p) => !positive(p.kg) || !positive(p.l) || !positive(p.w) || !positive(p.h))) errors.push("Cân nặng và kích thước mỗi kiện phải lớn hơn 0.");
  if (!Array.isArray(input.items) || input.items.length < 1 || input.items.length > 100) errors.push("Cần khai ít nhất một mặt hàng.");
  else if (input.items.some((i) => !cleanText(i.name) || !Number.isInteger(i.qty) || i.qty < 1 || !Number.isInteger(i.declaredValueVnd) || i.declaredValueVnd < 0 || !Number.isInteger(i.categoryId))) errors.push("Thông tin mặt hàng chưa hợp lệ.");
  const s = input.sender ?? ({} as PersonInput);
  const r = input.recipient ?? ({} as PersonInput);
  if (!cleanText(s.name) || !cleanText(s.address)) errors.push("Thiếu họ tên hoặc địa chỉ người gửi.");
  if (!isPlausibleVnPhone(s.phone ?? "")) errors.push("Số điện thoại người gửi không hợp lệ.");
  if (!isPlausibleEmail(s.email ?? "")) errors.push("Email người gửi không hợp lệ.");
  if (!cleanText(r.name) || !cleanText(r.address) || !cleanText(r.postal ?? "")) errors.push("Thiếu họ tên, địa chỉ hoặc mã bưu chính người nhận.");
  if (!isPlausibleIntlPhone(r.phone ?? "")) errors.push("Số điện thoại người nhận không hợp lệ.");
  if (!isPlausibleEmail(r.email ?? "")) errors.push("Email người nhận không hợp lệ.");
  return errors;
}

export async function createOrder(db: Db, input: CreateOrderInput): Promise<{ code: string; totalVnd: number }> {
  const errors = validateCreateInput(input);
  if (errors.length) throw new ServiceError(errors.join(" "));
  const config = await getPricingConfig(db, input.countryCode);
  if (!config) throw new ServiceError("Nước này chưa có bảng giá. Vui lòng liên hệ chúng tôi.", "no_rate"); // A-12
  const cats = new Set((await listCategories(db)).map((c) => c.id));
  if (input.items.some((i) => !cats.has(i.categoryId))) throw new ServiceError("Nhóm sản phẩm không hợp lệ.");
  const priced = computeQuote(input.parcels.map((p) => ({ actualKg: p.kg, lengthCm: p.l, widthCm: p.w, heightCm: p.h })), config);
  if (!priced.ok) throw new ServiceError("Không tính được giá cho kiện hàng này. Vui lòng liên hệ chúng tôi.", "no_rate");

  let code = "";
  for (let attempt = 0; attempt < 5; attempt++) {
    const candidate = generateOrderCode((len) => randomFillSync(new Uint8Array(len)));
    const exists = await db.query("select 1 from orders where code = $1", [candidate]);
    if (exists.rows.length === 0) {
      code = candidate;
      break;
    }
  }
  if (!code) throw new ServiceError("Không tạo được mã đơn, vui lòng thử lại.");

  const actor: Actor = { type: "customer", orderCode: code, method: "order_form" };
  return run(db, actor, "order.created", code, async (tx) => {
    const s = input.sender;
    const r = input.recipient;
    await tx.query(
      `insert into orders (code, country_code, sender_name, sender_phone, sender_phone_norm, sender_email, sender_address,
        recipient_name, recipient_phone, recipient_email, recipient_address, recipient_postal)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [code, input.countryCode, cleanText(s.name), cleanText(s.phone, 30), normalizeVnPhone(s.phone), cleanText(s.email), cleanText(s.address),
        cleanText(r.name), cleanText(r.phone, 30), cleanText(r.email), cleanText(r.address), cleanText(r.postal ?? "", 30)],
    );
    for (const [i, p] of input.parcels.entries()) {
      await tx.query("insert into parcels (order_code, seq, declared_kg, declared_l, declared_w, declared_h) values ($1,$2,$3,$4,$5,$6)", [code, i + 1, p.kg, p.l, p.w, p.h]);
    }
    for (const it of input.items) {
      await tx.query("insert into items (order_code, name, category_id, qty, declared_value_vnd) values ($1,$2,$3,$4,$5)", [code, cleanText(it.name, 200), it.categoryId, it.qty, it.declaredValueVnd]);
    }
    await insertQuote(tx, code, "estimate", priced.quote, config); // first price lock: rates at order creation (A-13)
    return { code, totalVnd: priced.quote.totalVnd };
  }, (r) => ({ estimateVnd: r.totalVnd }));
}

/* ----------------------------------------------------------------- reads */

export async function getOrderDetail(q: Queryable, rawCode: string): Promise<OrderDetail | null> {
  const code = normalizeOrderCode(rawCode);
  const { rows } = await q.query<Record<string, unknown>>(
    `select o.*, c.name_vi, c.name_en from orders o join countries c on c.code = o.country_code where o.code = $1`,
    [code],
  );
  if (rows.length === 0) return null;
  const o = rows[0];
  const s = await getSettings(q);
  const minPackVideos = num(s, "min_pack_videos");

  const parcels = (await q.query<Record<string, unknown>>("select * from parcels where order_code = $1 order by seq", [code])).rows.map((p) => ({
    id: n(p.id),
    seq: n(p.seq),
    declared: { kg: n(p.declared_kg), l: n(p.declared_l), w: n(p.declared_w), h: n(p.declared_h) },
    actual: p.actual_kg === null ? null : { kg: n(p.actual_kg), l: n(p.actual_l), w: n(p.actual_w), h: n(p.actual_h) },
  }));
  const items = (await q.query<Record<string, unknown>>(
    "select i.*, c.name_vi as category_vi from items i left join categories c on c.id = i.category_id where order_code = $1 order by i.id",
    [code],
  )).rows.map((i) => ({
    id: n(i.id), name: String(i.name), categoryVi: (i.category_vi as string) ?? null, qty: n(i.qty), declaredValueVnd: n(i.declared_value_vnd),
    result: (i.result as string) ?? null, actualQty: i.actual_qty === null ? null : n(i.actual_qty), note: (i.note as string) ?? null,
  }));
  const extras = (await q.query<Record<string, unknown>>("select id, name, qty from extra_items where order_code = $1 order by id", [code])).rows.map((e) => ({ id: n(e.id), name: String(e.name), qty: n(e.qty) }));
  const quotes = (await q.query<Record<string, unknown>>("select * from quotes where order_code = $1 order by id", [code])).rows;
  const toQuoteView = (row: Record<string, unknown> | undefined): QuoteView | null => {
    if (!row) return null;
    const snap = row.snapshot as { quote: Quote };
    return { ...snap.quote, kind: row.kind as "estimate" | "official", createdAt: iso(row.created_at) };
  };
  const estimate = toQuoteView(quotes.filter((x) => x.kind === "estimate").at(-1));
  const official = toQuoteView(quotes.filter((x) => x.kind === "official").at(-1));
  const quoteState = o.quote_state as QuoteState;
  const officialValid = official && quoteState !== "estimated";
  const priceVnd = officialValid ? official.totalVnd : estimate?.totalVnd ?? null;

  const payments = (await q.query<Record<string, unknown>>(
    "select p.*, u.name as by_name from payments p join staff_users u on u.id = p.recorded_by where order_code = $1 order by p.id",
    [code],
  )).rows.map((p) => ({ id: n(p.id), amountVnd: n(p.amount_vnd), method: String(p.method), reference: (p.reference as string) ?? null, kind: String(p.kind), reason: (p.reason as string) ?? null, by: String(p.by_name), at: iso(p.created_at) }));
  const paidVnd = payments.reduce((sum, p) => sum + p.amountVnd, 0);
  const payState = paymentState(paidVnd, officialValid ? official.totalVnd : null);

  const incidents = (await q.query<Record<string, unknown>>(
    `select i.*, uo.name as opened_name, uc.name as closed_name from incidents i
     left join staff_users uo on uo.id = i.opened_by left join staff_users uc on uc.id = i.closed_by
     where order_code = $1 order by i.id`,
    [code],
  )).rows.map((i) => ({
    id: n(i.id), type: String(i.type), typeVi: INCIDENT_TYPES[String(i.type)]?.vi ?? String(i.type), blocking: Boolean(i.blocking), status: String(i.status),
    reason: String(i.reason), openedBy: (i.opened_name as string) ?? null, openedAt: iso(i.opened_at), closedBy: (i.closed_name as string) ?? null,
    closedAt: isoOrNull(i.closed_at), resolution: (i.resolution as string) ?? null,
  }));
  const media = (await q.query<Record<string, unknown>>(
    "select m.*, u.name as by_name from media m join staff_users u on u.id = m.uploaded_by where order_code = $1 and deleted_at is null order by m.created_at",
    [code],
  )).rows.map((m) => ({ id: String(m.id), kind: m.kind as "photo" | "video", step: String(m.step), mime: String(m.mime), sizeBytes: n(m.size_bytes), by: String(m.by_name), at: iso(m.created_at) }));

  const c = await counts(q, code);
  const stage = o.stage as Stage;
  return {
    code,
    version: n(o.version),
    createdAt: iso(o.created_at),
    updatedAt: iso(o.updated_at),
    stage,
    quoteState,
    label: deriveLabel(stage, quoteState, payState),
    hasProblem: c.openIncidents > 0,
    country: { code: String(o.country_code), nameVi: String(o.name_vi), nameEn: String(o.name_en) },
    sender: { name: String(o.sender_name), phone: String(o.sender_phone), email: String(o.sender_email), address: String(o.sender_address) },
    recipient: { name: String(o.recipient_name), phone: String(o.recipient_phone), email: String(o.recipient_email), address: String(o.recipient_address), postal: String(o.recipient_postal) },
    parcels,
    items,
    extras,
    estimate,
    official: officialValid ? official : null,
    priceVnd,
    paidVnd,
    paymentState: payState,
    payments,
    incidents,
    media,
    receivedParcelCount: o.received_parcel_count === null ? null : n(o.received_parcel_count),
    receiveNote: (o.receive_note as string) ?? null,
    rejectReason: (o.reject_reason as string) ?? null,
    cancelReason: (o.cancel_reason as string) ?? null,
    confirmationVerifiedAt: isoOrNull(o.confirmation_verified_at),
    carrier: (o.carrier as string) ?? null,
    tracking: (o.tracking as string) ?? null,
    times: {
      received: isoOrNull(o.received_at), inspection: isoOrNull(o.inspection_started_at), processed: isoOrNull(o.processed_at),
      dispatched: isoOrNull(o.dispatched_at), completed: isoOrNull(o.completed_at), cancelled: isoOrNull(o.cancelled_at),
    },
    finalizeBlockers: finalizeBlockers({
      stage, itemsTotal: c.itemsTotal, itemsInspected: c.itemsDone, parcelsTotal: c.parcelsTotal, parcelsMeasured: c.parcelsMeasured,
      packVideos: c.packVideos, minPackVideos, blockingIncidents: c.blocking,
    }),
    dispatchChecks: dispatchChecks({
      stage, quote: quoteState, paidVnd, priceVnd: officialValid ? official.totalVnd : null, packVideos: c.packVideos, minPackVideos,
      carrier: String(o.carrier ?? ""), tracking: String(o.tracking ?? ""), blockingIncidents: c.blocking,
    }),
    minPackVideos,
  };
}

export type ListFilter = { search?: string; stage?: Stage | ""; problem?: boolean; label?: OrderLabel | "" };

export async function listOrders(q: Queryable, filter: ListFilter = {}): Promise<OrderRow[]> {
  const args: unknown[] = [];
  const where: string[] = [];
  if (filter.search?.trim()) {
    const term = filter.search.trim();
    args.push(`%${term.toLowerCase()}%`);
    const phone = normalizeVnPhone(term);
    let clause = `(lower(o.code) like $${args.length} or lower(o.sender_name) like $${args.length} or lower(o.recipient_name) like $${args.length}`;
    if (phone.length >= 3) {
      args.push(`%${phone}%`);
      clause += ` or o.sender_phone_norm like $${args.length}`;
    }
    where.push(`${clause})`);
  }
  if (filter.stage) {
    args.push(filter.stage);
    where.push(`o.stage = $${args.length}`);
  }
  const { rows } = await q.query<Record<string, unknown>>(
    `select o.code, o.created_at, o.updated_at, o.sender_name, o.sender_phone, o.stage, o.quote_state, c.name_vi,
       (select count(*)::int from parcels p where p.order_code = o.code) as parcel_count,
       (select coalesce(sum(amount_vnd),0)::bigint from payments p where p.order_code = o.code) as paid,
       (select count(*)::int from incidents i where i.order_code = o.code and i.status = 'open') as open_incidents,
       (select total_vnd from quotes q where q.order_code = o.code and q.kind = 'official' order by id desc limit 1) as official_total,
       (select total_vnd from quotes q where q.order_code = o.code and q.kind = 'estimate' order by id desc limit 1) as estimate_total
     from orders o join countries c on c.code = o.country_code
     ${where.length ? `where ${where.join(" and ")}` : ""}
     order by o.updated_at desc limit 500`,
    args,
  );
  const out = rows.map((r): OrderRow => {
    const quoteState = r.quote_state as QuoteState;
    const officialValid = r.official_total !== null && quoteState !== "estimated";
    const price = officialValid ? n(r.official_total) : r.estimate_total === null ? null : n(r.estimate_total);
    const paid = n(r.paid);
    const stage = r.stage as Stage;
    return {
      code: String(r.code), createdAt: iso(r.created_at), updatedAt: iso(r.updated_at), senderName: String(r.sender_name), senderPhone: String(r.sender_phone),
      countryVi: String(r.name_vi), stage, label: deriveLabel(stage, quoteState, paymentState(paid, officialValid ? price : null)),
      hasProblem: n(r.open_incidents) > 0, parcelCount: n(r.parcel_count), priceVnd: price, paidVnd: paid,
    };
  });
  return out.filter((r) => (!filter.problem || r.hasProblem) && (!filter.label || r.label === filter.label));
}

/* ------------------------------------------------------- warehouse steps */

export async function receiveOrder(db: Db, actor: Actor, code: string, version: number, parcelCount: number, note: string) {
  db = asActor(db, actor);
  const staff = requireRole(actor, ["staff", "admin"]);
  return run(db, staff, "order.received", code, async (tx) => {
    const o = await loadForUpdate(tx, code);
    if (o.stage !== "created") throw new ServiceError("Đơn này đã được nhận hoặc không còn ở bước chờ nhận.");
    if (!Number.isInteger(parcelCount) || parcelCount < 1) throw new ServiceError("Số kiện nhận phải từ 1 trở lên.");
    const declared = (await tx.query<{ n: number }>("select count(*)::int as n from parcels where order_code = $1", [code])).rows[0].n;
    const mismatch = parcelCount !== n(declared);
    const cleanNote = cleanText(note);
    if (mismatch && !cleanNote) throw new ServiceError("Số kiện khác khai báo: cần ghi chú.");
    const s = await getSettings(tx);
    const photos = (await tx.query<{ n: number }>("select count(*)::int as n from media where order_code = $1 and step = 'receive' and kind = 'photo' and deleted_at is null", [code])).rows[0].n;
    if (photos < num(s, "min_receive_photos")) throw new ServiceError(`Cần ít nhất ${num(s, "min_receive_photos")} ảnh kiện đến.`);
    await bump(tx, code, version, "stage = 'received', received_at = now(), received_parcel_count = $2, receive_note = $3", [parcelCount, cleanNote || null]);
    if (mismatch) {
      // C-09: record, flag an incident, keep processing.
      await tx.query("insert into incidents (order_code, type, blocking, reason, opened_by) values ($1,'parcel_count',false,$2,$3)", [code, `Khai ${declared} kiện, nhận ${parcelCount}. ${cleanNote}`, staff.id]);
    }
    return { parcelCount, mismatch };
  }, (r) => r);
}

export async function startInspection(db: Db, actor: Actor, code: string, version: number) {
  db = asActor(db, actor);
  const staff = requireRole(actor, ["staff", "admin"]);
  return run(db, staff, "order.inspection_started", code, async (tx) => {
    const o = await loadForUpdate(tx, code);
    if (o.stage !== "received") throw new ServiceError("Chỉ bắt đầu kiểm khi đơn đã được nhận.");
    await bump(tx, code, version, "stage = 'inspecting', inspection_started_at = now()");
    return {};
  });
}

const ITEM_INCIDENT: Record<string, string> = { missing: "missing", wrong: "wrong", damaged: "damaged" };

export async function setItemResult(db: Db, actor: Actor, code: string, version: number, itemId: number, result: "ok" | "missing" | "wrong" | "damaged", actualQty: number | null, note: string) {
  db = asActor(db, actor);
  const staff = requireRole(actor, ["staff", "admin"]);
  return run(db, staff, "item.inspected", code, async (tx) => {
    const o = await loadForUpdate(tx, code);
    if (o.stage !== "inspecting") throw new ServiceError("Bấm \"Bắt đầu kiểm\" trước khi ghi kết quả.");
    if (!["ok", "missing", "wrong", "damaged"].includes(result)) throw new ServiceError("Kết quả kiểm không hợp lệ.");
    const item = await tx.query<{ id: number; name: string }>("select id, name from items where id = $1 and order_code = $2", [itemId, code]);
    if (item.rows.length === 0) throw new ServiceError("Không tìm thấy mặt hàng.");
    const cleanNote = cleanText(note);
    if (result !== "ok" && !cleanNote) throw new ServiceError("Có sai lệch: cần ghi chú.");
    await tx.query("update items set result = $1, actual_qty = $2, note = $3 where id = $4", [result, actualQty, cleanNote || null, itemId]);
    const incidentType = ITEM_INCIDENT[result];
    if (incidentType) {
      const open = await tx.query("select 1 from incidents where order_code = $1 and item_id = $2 and type = $3 and status = 'open'", [code, itemId, incidentType]);
      if (open.rows.length === 0) {
        // C-04: missing / wrong pause the order (blocking); damaged is recorded and processing continues.
        await tx.query("insert into incidents (order_code, type, blocking, reason, item_id, opened_by) values ($1,$2,$3,$4,$5,$6)", [
          code, incidentType, INCIDENT_TYPES[incidentType].blocking, `${item.rows[0].name}: ${cleanNote}`, itemId, staff.id,
        ]);
      }
    }
    await bump(tx, code, version);
    return { itemId, result };
  }, (r) => r);
}

export async function addExtraItem(db: Db, actor: Actor, code: string, version: number, name: string, qty: number) {
  db = asActor(db, actor);
  const staff = requireRole(actor, ["staff", "admin"]);
  return run(db, staff, "item.extra_added", code, async (tx) => {
    const o = await loadForUpdate(tx, code);
    if (o.stage !== "inspecting") throw new ServiceError("Chỉ ghi hàng phát sinh khi đang kiểm.");
    const clean = cleanText(name, 200);
    if (!clean || !Number.isInteger(qty) || qty < 1) throw new ServiceError("Nhập tên và số lượng hàng phát sinh.");
    await tx.query("insert into extra_items (order_code, name, qty) values ($1,$2,$3)", [code, clean, qty]);
    await tx.query("insert into incidents (order_code, type, blocking, reason, opened_by) values ($1,'extra',true,$2,$3)", [code, `Hàng ngoài khai báo: ${clean} × ${qty}`, staff.id]);
    await bump(tx, code, version);
    return { name: clean, qty };
  }, (r) => r);
}

export async function saveMeasurements(db: Db, actor: Actor, code: string, version: number, parcels: { id: number; kg: number; l: number; w: number; h: number }[]) {
  db = asActor(db, actor);
  const staff = requireRole(actor, ["staff", "admin"]);
  return run(db, staff, "parcels.measured", code, async (tx) => {
    const o = await loadForUpdate(tx, code);
    if (o.stage !== "inspecting") throw new ServiceError("Chỉ đo khi đơn đang kiểm & đóng gói. Đơn đã chốt thì phải nhờ admin mở lại.");
    for (const p of parcels) {
      if (![p.kg, p.l, p.w, p.h].every(positive)) throw new ServiceError("Cân nặng và kích thước phải lớn hơn 0.");
      const res = await tx.query("update parcels set actual_kg = $1, actual_l = $2, actual_w = $3, actual_h = $4 where id = $5 and order_code = $6 returning id", [p.kg, p.l, p.w, p.h, p.id, code]);
      if (res.rows.length === 0) throw new ServiceError("Không tìm thấy kiện.");
    }
    await bump(tx, code, version);
    return { parcels: parcels.length };
  }, (r) => r);
}

export async function finalizeProcessing(db: Db, actor: Actor, code: string, version: number) {
  db = asActor(db, actor);
  const staff = requireRole(actor, ["staff", "admin"]);
  return run(db, staff, "order.processed", code, async (tx) => {
    const o = await loadForUpdate(tx, code);
    const s = await getSettings(tx);
    const c = await counts(tx, code);
    const blockers = finalizeBlockers({
      stage: o.stage, itemsTotal: c.itemsTotal, itemsInspected: c.itemsDone, parcelsTotal: c.parcelsTotal, parcelsMeasured: c.parcelsMeasured,
      packVideos: c.packVideos, minPackVideos: num(s, "min_pack_videos"), blockingIncidents: c.blocking,
    });
    if (blockers.length) throw new ServiceError(blockers.join(". "));
    const config = await getPricingConfig(tx, o.country_code);
    if (!config) throw new ServiceError("Nước nhận chưa có bảng giá. Báo admin cập nhật bảng giá.", "no_rate");
    const rows = (await tx.query<Record<string, unknown>>("select actual_kg, actual_l, actual_w, actual_h from parcels where order_code = $1 order by seq", [code])).rows;
    const priced = computeQuote(rows.map((p) => ({ actualKg: n(p.actual_kg), lengthCm: n(p.actual_l), widthCm: n(p.actual_w), heightCm: n(p.actual_h) })), config);
    if (!priced.ok) throw new ServiceError("Không có bậc giá phù hợp với cân nặng này. Báo admin.", "no_rate");
    await insertQuote(tx, code, "official", priced.quote, config); // second price lock: rates at recalculation (A-13)
    const estimate = (await latestQuote(tx, code, "estimate")) ?? 0;
    const diff = priced.quote.totalVnd - estimate;
    const needsConfirm = Math.abs(diff) > num(s, "confirm_threshold_vnd"); // A-11: VND threshold
    await bump(tx, code, version, "stage = 'processed', processed_at = now(), quote_state = $2, reject_reason = null, confirmation_verified_at = null, confirmation_verified_by = null", [needsConfirm ? "awaiting_confirmation" : "not_required"]);
    return { officialVnd: priced.quote.totalVnd, estimateVnd: estimate, diff, needsConfirm };
  }, (r) => r);
}

export async function setShipment(db: Db, actor: Actor, code: string, version: number, carrier: string, tracking: string) {
  db = asActor(db, actor);
  const staff = requireRole(actor, ["staff", "admin"]);
  return run(db, staff, "order.shipment_info", code, async (tx) => {
    const o = await loadForUpdate(tx, code);
    if (o.stage !== "processed") throw new ServiceError("Chỉ nhập thông tin vận chuyển sau khi chốt xử lý kho.");
    const c = cleanText(carrier, 80);
    const t = cleanText(tracking, 80);
    if (!c || !t) throw new ServiceError("Cần chọn hãng vận chuyển và nhập mã tracking.");
    const dup = await tx.query<{ code: string }>("select code from orders where tracking = $1 and code <> $2", [t, code]);
    await bump(tx, code, version, "carrier = $2, tracking = $3", [c, t]);
    return { carrier: c, tracking: t, duplicateOf: dup.rows[0]?.code ?? null };
  }, (r) => r);
}

export async function dispatchOrder(db: Db, actor: Actor, code: string, version: number) {
  db = asActor(db, actor);
  const staff = requireRole(actor, ["staff", "admin"]);
  return run(db, staff, "order.dispatched", code, async (tx) => {
    const detail = await getOrderDetail(tx, code);
    if (!detail) throw new ServiceError("Không tìm thấy đơn.", "not_found");
    if (detail.stage !== "processed") throw new ServiceError("Đơn chưa ở bước chờ gửi.");
    const missing = detail.dispatchChecks.filter(([, ok]) => !ok).map(([label]) => label);
    if (missing.length) throw new ServiceError(`Chưa đủ điều kiện gửi: ${missing.join("; ")}.`);
    await bump(tx, code, version, "stage = 'dispatched', dispatched_at = now()");
    return { carrier: detail.carrier, tracking: detail.tracking };
  }, (r) => r);
}

/* ---------------------------------------------------------------- media */

export async function recordMedia(db: Db, actor: Actor, m: { id: string; code: string; kind: "photo" | "video"; step: string; fileName: string; mime: string; sizeBytes: number }) {
  db = asActor(db, actor);
  const staff = requireRole(actor, ["staff", "admin"]);
  return run(db, staff, "media.uploaded", m.code, async (tx) => {
    const o = await loadForUpdate(tx, m.code);
    if (["dispatched", "completed", "cancelled"].includes(o.stage)) throw new ServiceError("Đơn đã đóng, không thêm bằng chứng được.");
    if (!["receive", "inspect", "pack", "other"].includes(m.step)) throw new ServiceError("Bước không hợp lệ.");
    await tx.query("insert into media (id, order_code, kind, step, file_name, mime, size_bytes, uploaded_by) values ($1,$2,$3,$4,$5,$6,$7,$8)", [
      m.id, m.code, m.kind, m.step, cleanText(m.fileName, 200), m.mime, m.sizeBytes, staff.id,
    ]);
    return { id: m.id, kind: m.kind, step: m.step, sizeBytes: m.sizeBytes };
  }, (r) => r);
}

export async function getMedia(q: Queryable, id: string) {
  const { rows } = await q.query<{ id: string; order_code: string; mime: string; kind: string; deleted_at: unknown }>("select id, order_code, mime, kind, deleted_at from media where id = $1", [id]);
  return rows[0] ?? null;
}

export async function deleteMedia(db: Db, actor: Actor, id: string, reason: string) {
  db = asActor(db, actor);
  const admin = requireRole(actor, ["admin"]); // E-04: employees cannot delete
  const m = await getMedia(db, id);
  if (!m) throw new ServiceError("Không tìm thấy tệp.", "not_found");
  return run(db, admin, "media.deleted", m.order_code, async (tx) => {
    const clean = cleanText(reason);
    if (!clean) throw new ServiceError("Cần lý do xóa.");
    await tx.query("update media set deleted_at = now(), deleted_by = $1, delete_reason = $2 where id = $3 and deleted_at is null", [admin.id, clean, id]);
    return { id, reason: clean };
  }, (r) => r);
}

/* --------------------------------------------------------- customer side */

export async function confirmQuote(db: Db, code: string) {
  const actor: Actor = { type: "customer", orderCode: code, method: "code+sender_phone" };
  return run(db, actor, "quote.confirmed", code, async (tx) => {
    const o = await loadForUpdate(tx, code);
    if (o.stage !== "processed" || o.quote_state !== "awaiting_confirmation") throw new ServiceError("Đơn này không chờ xác nhận giá.");
    const official = await latestQuote(tx, code, "official");
    await bump(tx, code, o.version, "quote_state = 'confirmed'"); // C-11: fails if staff changed the order meanwhile
    return { officialVnd: official, needsAdminVerification: true };
  }, (r) => r);
}

export async function rejectQuote(db: Db, code: string, reason: string) {
  const actor: Actor = { type: "customer", orderCode: code, method: "code+sender_phone" };
  return run(db, actor, "quote.rejected", code, async (tx) => {
    const o = await loadForUpdate(tx, code);
    if (o.stage !== "processed" || o.quote_state !== "awaiting_confirmation") throw new ServiceError("Đơn này không chờ xác nhận giá.");
    const clean = cleanText(reason);
    if (!clean) throw new ServiceError("Vui lòng cho biết lý do.");
    await bump(tx, code, o.version, "quote_state = 'rejected', reject_reason = $2", [clean]);
    return { reason: clean };
  }, (r) => r);
}

/* ----------------------------------------------------------- admin side */

const PAYMENT_METHODS = ["Chuyển khoản", "Tiền mặt tại kho", "Cổng thanh toán (đã đối chiếu)"];
export const paymentMethods = (): string[] => [...PAYMENT_METHODS];

export async function recordPayment(db: Db, actor: Actor, code: string, input: { amountVnd: number; method: string; reference: string; kind: "payment" | "adjustment"; reason: string }) {
  db = asActor(db, actor);
  const admin = requireRole(actor, ["admin"]); // D-02: admins only
  return run(db, admin, input.kind === "payment" ? "payment.recorded" : "payment.adjusted", code, async (tx) => {
    const o = await loadForUpdate(tx, code);
    if (o.stage === "cancelled") throw new ServiceError("Đơn đã hủy.");
    if (!Number.isInteger(input.amountVnd) || input.amountVnd === 0) throw new ServiceError("Số tiền phải là số nguyên VND khác 0.");
    if (input.kind === "payment" && input.amountVnd < 0) throw new ServiceError("Khoản thu phải lớn hơn 0. Dùng điều chỉnh để ghi số âm.");
    if (!PAYMENT_METHODS.includes(input.method)) throw new ServiceError("Phương thức thanh toán không hợp lệ.");
    const reason = cleanText(input.reason);
    if (input.kind === "adjustment" && !reason) throw new ServiceError("Điều chỉnh cần lý do.");
    await tx.query("insert into payments (order_code, amount_vnd, method, reference, kind, reason, recorded_by) values ($1,$2,$3,$4,$5,$6,$7)", [
      code, input.amountVnd, input.method, cleanText(input.reference, 100) || null, input.kind, reason || null, admin.id,
    ]);
    await bump(tx, code, undefined);
    return { amountVnd: input.amountVnd, method: input.method, kind: input.kind };
  }, (r) => r);
}

export async function openIncident(db: Db, actor: Actor, code: string, type: string, reason: string) {
  db = asActor(db, actor);
  const staff = requireRole(actor, ["staff", "admin"]); // N-06: employees open
  return run(db, staff, "incident.opened", code, async (tx) => {
    await loadForUpdate(tx, code);
    const def = INCIDENT_TYPES[type];
    if (!def) throw new ServiceError("Loại sự cố không hợp lệ.");
    const clean = cleanText(reason);
    if (!clean) throw new ServiceError("Cần mô tả sự cố.");
    await tx.query("insert into incidents (order_code, type, blocking, reason, opened_by) values ($1,$2,$3,$4,$5)", [code, type, def.blocking, clean, staff.id]);
    await bump(tx, code, undefined);
    return { type, blocking: def.blocking };
  }, (r) => r);
}

export async function closeIncident(db: Db, actor: Actor, code: string, incidentId: number, resolution: string) {
  db = asActor(db, actor);
  const admin = requireRole(actor, ["admin"]); // N-06: only admins close
  return run(db, admin, "incident.closed", code, async (tx) => {
    const clean = cleanText(resolution);
    if (!clean) throw new ServiceError("Cần ghi cách giải quyết.");
    const res = await tx.query("update incidents set status = 'closed', closed_by = $1, closed_at = now(), resolution = $2 where id = $3 and order_code = $4 and status = 'open' returning id", [admin.id, clean, incidentId, code]);
    if (res.rows.length === 0) throw new ServiceError("Sự cố không còn mở.");
    await bump(tx, code, undefined);
    return { incidentId, resolution: clean };
  }, (r) => r);
}

export async function reopenIncident(db: Db, actor: Actor, code: string, incidentId: number, reason: string) {
  db = asActor(db, actor);
  const admin = requireRole(actor, ["admin"]);
  return run(db, admin, "incident.reopened", code, async (tx) => {
    const clean = cleanText(reason);
    if (!clean) throw new ServiceError("Cần lý do mở lại.");
    const res = await tx.query("update incidents set status = 'open', closed_by = null, closed_at = null, resolution = null where id = $1 and order_code = $2 and status = 'closed' returning id", [incidentId, code]);
    if (res.rows.length === 0) throw new ServiceError("Sự cố không ở trạng thái đã đóng.");
    await bump(tx, code, undefined);
    return { incidentId, reason: clean };
  }, (r) => r);
}

export async function cancelOrder(db: Db, actor: Actor, code: string, reason: string) {
  db = asActor(db, actor);
  const admin = requireRole(actor, ["admin"]); // B-05: admin only
  return run(db, admin, "order.cancelled", code, async (tx) => {
    const o = await loadForUpdate(tx, code);
    if (["dispatched", "completed", "cancelled"].includes(o.stage)) throw new ServiceError("Không thể hủy đơn đã gửi, đã hoàn tất hoặc đã hủy.");
    const clean = cleanText(reason);
    if (!clean) throw new ServiceError("Cần lý do hủy.");
    await bump(tx, code, undefined, "stage = 'cancelled', cancelled_at = now(), cancel_reason = $2", [clean]);
    return { reason: clean };
  }, (r) => r);
}

export async function completeOrder(db: Db, actor: Actor, code: string) {
  db = asActor(db, actor);
  const admin = requireRole(actor, ["admin"]); // D-08: admin, manually
  return run(db, admin, "order.completed", code, async (tx) => {
    const o = await loadForUpdate(tx, code);
    if (o.stage !== "dispatched") throw new ServiceError("Chỉ hoàn tất đơn đã gửi đi.");
    await bump(tx, code, undefined, "stage = 'completed', completed_at = now()");
    return {};
  });
}

export async function reopenProcessing(db: Db, actor: Actor, code: string, reason: string) {
  db = asActor(db, actor);
  const admin = requireRole(actor, ["admin"]); // C-10: locked after finalisation, admin reopens with a reason
  return run(db, admin, "order.reopened", code, async (tx) => {
    const o = await loadForUpdate(tx, code);
    if (o.stage !== "processed") throw new ServiceError("Chỉ mở lại đơn đã chốt và chưa gửi.");
    const clean = cleanText(reason);
    if (!clean) throw new ServiceError("Cần lý do mở lại.");
    // Any customer confirmation is cancelled; the price is recalculated at the next finalisation.
    await bump(tx, code, undefined, "stage = 'inspecting', processed_at = null, quote_state = 'estimated', confirmation_verified_at = null, confirmation_verified_by = null");
    return { reason: clean, previousQuoteState: o.quote_state };
  }, (r) => r);
}

export async function verifyConfirmation(db: Db, actor: Actor, code: string) {
  db = asActor(db, actor);
  const admin = requireRole(actor, ["admin"]); // B-08 b: admin re-verifies an online confirmation
  return run(db, admin, "quote.confirmation_verified", code, async (tx) => {
    const o = await loadForUpdate(tx, code);
    if (o.quote_state !== "confirmed") throw new ServiceError("Chưa có xác nhận của khách để xác minh.");
    await bump(tx, code, undefined, "confirmation_verified_at = now(), confirmation_verified_by = $2", [admin.id]);
    return {};
  });
}

export async function logView(db: Db, actor: StaffActor, code: string, what: string) {
  db = asActor(db, actor);
  await audit(db, actor, "order.viewed", code, "success", { what }); // N-03 d
}

export async function orderHistory(q: Queryable, code: string) {
  const { rows } = await q.query<Record<string, unknown>>(
    "select at, actor_label, action, outcome, detail from audit_log where order_code = $1 and action <> 'order.viewed' order by id",
    [code],
  );
  return rows.map((r) => ({ at: iso(r.at), actor: String(r.actor_label ?? ""), action: String(r.action), outcome: String(r.outcome), detail: r.detail as Record<string, unknown> }));
}

export function isOrderCode(input: string): boolean {
  return isValidOrderCode(input);
}

export function quoteIsFinal(q: QuoteState): boolean {
  return priceIsFinal(q);
}
