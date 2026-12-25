import { randomUUID } from "node:crypto";
import { isPlausibleVnPhone, normalizeVnPhone } from "@/lib/phone";
import { ServiceError, audit, type Actor } from "../audit";
import { termKey } from "../auth";
import { exportGuard } from "./reportExport";
import { type Db, type Queryable, asActor } from "../db";
import { mediaType, removeCMedia } from "../mediaStore";
import { iso, n, run, staff } from "./core";
import { ordersOnHold } from "./retention";
import { now } from "../clock";

// Data subject rights (plan 07 C3, 06 §3): the system owner finds one sender by phone, exports
// everything kept about them, or erases it. Erase replaces sender + receiver personal fields with
// "đã xóa", purges the order's own media files (same mechanism as retention: row kept, purged_at set,
// file removed after commit) and keeps codes, statuses, amounts and every ledger untouched.
// Orders still moving (not delivered / cancelled) are never erased; they are listed instead.
// Audit rows hold only order codes and counts.

export const ERASED = "đã xóa";
const CLOSED = ["delivered", "cancelled", "refused"];
// Plan 11: an international order ends with us when it is handed to Ellie (status stays "handed";
// Ellie delivers abroad), so from then on it may be erased too.
const closed = (o: Record<string, unknown>) => CLOSED.includes(String(o.status)) || (o.ellie_handed_at !== null && o.ellie_handed_at !== undefined);
// Columns that are internal (secrets, staff ids) and never part of an export.
const INTERNAL = new Set(["link_token_hash", "pickup_code", "sender_phone_norm", "version", "origin_agency_id", "agency_id", "route_id", "created_by", "check_started_by", "checked_by", "resolved_by", "pic_user_id", "assigned_user_id", "blocked_next"]);
const PERSONAL = new Set(["sender_name", "sender_phone", "sender_address", "receiver_name", "receiver_phone", "receiver_province", "receiver_address", "receiver_city", "receiver_postcode"]);

function phoneOf(raw: string) {
  const p = normalizeVnPhone(String(raw ?? ""));
  if (!isPlausibleVnPhone(p)) throw new ServiceError("Số điện thoại không hợp lệ.");
  return p;
}

async function ordersOf(q: Queryable, phone: string) {
  return (await q.query<Record<string, unknown>>(
    `select o.*, a.name as agency_name, r.name as route_name from c_orders o join agencies a on a.id = o.agency_id join routes r on r.id = o.route_id
     where o.sender_phone_norm = $1 order by o.created_at, o.code`, [phone],
  )).rows;
}

export async function findSubject(q: Queryable, actor: Actor, rawPhone: string) {
  q = asActor(q, actor);
  const a = staff(actor, ["admin"]);
  const phone = phoneOf(rawPhone);
  const rows = await ordersOf(q, phone);
  await audit(q, a, "c.privacy.lookup", null, "success", { phoneKey: termKey("phone", phone), rows: rows.length }); // unit 10a (M6)
  return rows.map((o) => ({
    code: String(o.code), status: String(o.status), createdAt: iso(o.created_at)!, senderName: String(o.sender_name ?? ""), erasable: closed(o),
  }));
}

export async function exportSubject(db: Db, actor: Actor, rawPhone: string) {
  db = asActor(db, actor);
  const a = staff(actor, ["admin"]);
  const phone = phoneOf(rawPhone);
  const wm = await exportGuard(db, a, "c.privacy.exported"); // unit 10a (D4): daily cap + request id
  return run(db, a, "c.privacy.exported", null, async (tx) => {
    const orders = [];
    for (const o of await ordersOf(tx, phone)) {
      const code = String(o.code);
      const other: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(o)) if (!INTERNAL.has(k) && !PERSONAL.has(k) && !["code", "status", "agency_name", "route_name"].includes(k)) other[k] = v instanceof Date ? v.toISOString() : v;
      orders.push({
        code, status: String(o.status), agency: String(o.agency_name), route: String(o.route_name),
        sender: { name: o.sender_name ?? null, phone: String(o.sender_phone), address: o.sender_address ?? null },
        receiver: { name: o.receiver_name ?? null, phone: o.receiver_phone ?? null, province: o.receiver_province ?? null, address: o.receiver_address ?? null, city: o.receiver_city ?? null, postcode: o.receiver_postcode ?? null },
        details: other, // every other column, including consent columns when present
        parcels: (await tx.query<{ code: string }>("select code from c_parcels where order_code = $1 order by seq", [code])).rows.map((p) => p.code),
        payments: (await tx.query<Record<string, unknown>>("select amount_vnd, method, created_at from c_ledger_customer where order_code = $1 order by id", [code])).rows.map((l) => ({ amountVnd: n(l.amount_vnd), method: String(l.method), at: iso(l.created_at) })),
        cod: (await tx.query<Record<string, unknown>>("select stage, kind, amount_vnd, created_at from c_ledger_cod where order_code = $1 order by id", [code])).rows.map((l) => ({ stage: String(l.stage), kind: String(l.kind), amountVnd: n(l.amount_vnd), at: iso(l.created_at) })),
        media: (await tx.query<Record<string, unknown>>("select id, purpose, kind, created_at, purged_at from c_media where owner = $1 order by created_at", [`order:${code}`])).rows.map((m) => ({ id: String(m.id), purpose: String(m.purpose), kind: String(m.kind), at: iso(m.created_at), purged: m.purged_at !== null })),
      });
    }
    return { exportedAt: new Date().toISOString(), exportedBy: wm.email, requestId: wm.requestId, orders };
  }, (r) => ({ orders: r.orders.map((o) => o.code), count: r.orders.length, rows: r.orders.length, requestId: wm.requestId }));
}

export async function eraseSubject(db: Db, actor: Actor, rawPhone: string) {
  db = asActor(db, actor);
  const a = staff(actor, ["admin"]);
  const phone = phoneOf(rawPhone);
  const result = await run(db, a, "c.privacy.erased", null, async (tx) => {
    const rows = await ordersOf(tx, phone);
    const erased = rows.filter(closed).map((o) => String(o.code));
    const pending = rows.filter((o) => !closed(o)).map((o) => ({ code: String(o.code), status: String(o.status) }));
    for (const code of erased) {
      // The phone key becomes a random value: not derived from the old number, so it cannot be reversed or searched.
      await tx.query(
        `update c_orders set sender_name = $2, sender_phone = $2, sender_phone_norm = $3, sender_address = $2,
           receiver_name = $2, receiver_phone = $2, receiver_address = $2, receiver_province = $2,
           receiver_city = case when receiver_city is null then null else $2 end,
           receiver_postcode = case when receiver_postcode is null then null else $2 end,
           declared_note = case when declared_note is null then null else $2 end,
           quote_note = case when quote_note is null then null else $2 end,
           declared_items_json = null, link_expires_at = now(),
           erased_at = now(), updated_at = now() where code = $1`,
        [code, ERASED, `erased:${randomUUID()}`],
      );
    }
    // Unit 01: the retired single-warehouse app's orders of the same phone lose name, phone, email, address and
    // free text too; codes, stages and money rows (payments, quotes) stay.
    const legacy = (await tx.query(
      `update orders set sender_name = $2, sender_phone = $2, sender_phone_norm = 'erased:' || gen_random_uuid()::text, sender_email = $2, sender_address = $2,
         recipient_name = $2, recipient_phone = $2, recipient_email = $2, recipient_address = $2, recipient_postal = $2,
         receive_note = case when receive_note is null then null else $2 end,
         cancel_reason = case when cancel_reason is null then null else $2 end,
         reject_reason = case when reject_reason is null then null else $2 end,
         updated_at = now()
       where sender_phone_norm = $1 returning code`, [phone, ERASED],
    )).rows.map((r) => String((r as { code: string }).code));
    // The customer's old and new details from changes and edits (the audit log keeps only references).
    if (erased.length) await tx.query("delete from c_pii_history where order_code = any($1::text[])", [erased]);
    if (erased.length) await tx.query("delete from c_pii_pending where order_code = any($1::text[])", [erased]); // unit 10a
    if (erased.length) {
      // Unit 03: free text written around the customer goes too. Subjects are the order or one of its parcels
      // (incidents 'order:X' / 'parcel:X-Pn', notifications 'X' / 'X-Pn').
      await tx.query(
        `update c_incidents set note = $2, resolution = case when resolution is null then null else $2 end
          where regexp_replace(subject, '^(order|parcel):|-P[0-9]+$', '', 'g') = any($1::text[])`, [erased, ERASED],
      );
      await tx.query(
        "update c_notifications set message = subject || ': ' || $2 where regexp_replace(subject, '-P[0-9]+$', '') = any($1::text[])", [erased, ERASED],
      );
      // File names come from the phone ("passport Nguyen Van A.jpg"); held evidence keeps its file, not its name.
      await tx.query("update c_media set file_name = kind where owner = any($1::text[])", [erased.map((c) => `order:${c}`)]);
    }
    if (legacy.length) await tx.query("update media set file_name = kind where order_code = any($1::text[])", [legacy]);
    // Photos and videos of an order under an open or recent incident are evidence for that dispute: they stay
    // until the hold ends and the nightly retention removes them (audit 21/11/2026). The text details go now.
    const held = await ordersOnHold(tx, erased, now());
    const media = (await tx.query<{ id: string; owner: string; mime: string }>(
      "select id, owner, mime from c_media where purged_at is null and owner = any($1::text[]) order by id", [erased.filter((c) => !held.has(c)).map((c) => `order:${c}`)],
    )).rows;
    if (media.length) await tx.query("update c_media set purged_at = now() where id = any($1::text[])", [media.map((m) => m.id)]);
    if (pending.length === 0 && erased.length > 0) {
      await tx.query(
        "update c_customers set phone_norm = $2, phone_display = $3, full_name = $3, default_address = $3, profile_version = profile_version + 1, updated_at = now() where phone_norm = $1",
        [phone, `erased:${randomUUID()}`, ERASED],
      );
    }
    return { erased, pending, files: media.length, media, evidenceHeld: [...held], legacy };
  }, (r) => ({ erased: r.erased, pending: r.pending.map((p) => p.code), erasedCount: r.erased.length, files: r.files, evidenceHeld: r.evidenceHeld, legacyErased: r.legacy }));
  // Files go only after the rows are committed (same order as retention).
  for (const m of result.media) {
    const t = mediaType(m.mime);
    if (t) await removeCMedia(m.owner, m.id, t.ext);
  }
  return { erased: result.erased, pending: result.pending, files: result.files, evidenceHeld: result.evidenceHeld, legacyErased: result.legacy };
}
