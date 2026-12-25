import { INCIDENT_TYPE } from "@/lib/c/labels";
import { ServiceError, type Actor, type StaffActor } from "../audit";
import { now } from "../clock";
import { type Db, type Queryable, asActor, asSystem } from "../db";
import { removeCMedia } from "../mediaStore";
import { staffSeesRow, staffSeesSql } from "./assign";
import { NOT_FOUND, agencyScope, claimClientOp, clean, custodyOf, driverCanSeeBag, driverCanSeeBox, driverCanSeeOrder, inScope, iso, n, notify, parseClientAt, run, staff } from "./core";
import { releaseBox } from "./held";

// Media (photos/videos) and incident reports for orders, boxes, and master bags.
// owner = 'order:<code>' | 'box:<code>' | 'bag:<code>'.

export type Purpose = "declare" | "seal_departure" | "seal_arrival" | "incident" | "delivery" | "pack" | "inspect" | "ellie_receipt" | "other";

const BOX_COURIER_PURPOSES = new Set(["seal_departure", "seal_arrival", "ellie_receipt"]);

async function ownerAgency(q: Queryable, owner: string): Promise<{ agencyId: number; tripCode: string | null; status: string; orderRow?: Record<string, unknown>; boxRow?: Record<string, unknown>; bagRow?: Record<string, unknown> } | null> {
  const [type, code] = owner.split(":");
  if (type === "order") {
    const r = (await q.query<Record<string, unknown>>(
      "select code, agency_id, status, send_mode, quote_confirmed_at, assigned_user_id, pic_user_id, created_by from c_orders where code = $1",
      [code],
    )).rows[0];
    if (!r) return null;
    const trip = (await q.query<{ trip_code: string | null }>("select b.trip_code from c_box_items i join c_boxes b on b.code = i.box_code where i.order_code = $1 and b.trip_code is not null limit 1", [code])).rows[0];
    return { agencyId: n(r.agency_id), tripCode: trip?.trip_code ?? null, status: String(r.status), orderRow: r };
  }
  if (type === "box") {
    const r = (await q.query<Record<string, unknown>>("select code, agency_id, trip_code, status from c_boxes where code = $1", [code])).rows[0];
    return r ? { agencyId: n(r.agency_id), tripCode: (r.trip_code as string) ?? null, status: String(r.status), boxRow: r } : null;
  }
  if (type === "bag") {
    const r = (await q.query<Record<string, unknown>>("select code, agency_id, trip_code, status from c_master_bags where code = $1", [code])).rows[0];
    return r ? { agencyId: n(r.agency_id), tripCode: (r.trip_code as string) ?? null, status: String(r.status), bagRow: r } : null;
  }
  return null;
}

async function partnerOwnsTrip(q: Queryable, partnerId: number, tripCode: string | null) {
  if (!tripCode) return false;
  return (await q.query("select 1 from c_trips where code = $1 and partner_id = $2", [tripCode, partnerId])).rows.length > 0;
}

async function tripDriverOf(q: Queryable, driverId: number, tripCode: string | null) {
  if (!tripCode) return false;
  // Driver access auto-expires once the trip is handed/closed.
  return (await q.query("select 1 from c_trips where code = $1 and driver_id = $2 and status = 'loading'", [tripCode, driverId])).rows.length > 0;
}

// May this account attach a file of this purpose to this order/box/bag?
export async function assertCanUpload(q: Queryable, a: StaffActor, owner: string, purpose: Purpose) {
  q = asActor(q, a);
  const o = await ownerAgency(q, owner);
  if (!o) throw NOT_FOUND();
  if (a.role === "partner") {
    const allowed = owner.startsWith("box:") ? ["seal_arrival", "incident"] : owner.startsWith("order:") ? ["delivery", "incident"] : [];
    if (!allowed.includes(purpose) || !(await partnerOwnsTrip(q, a.id, o.tripCode))) throw NOT_FOUND();
    // Delivery evidence only for an order handed to the partner and not yet closed, as deliver() requires (red team 17/12/2026).
    if (purpose === "delivery" && o.status !== "handed") throw new ServiceError("Đơn chưa được bàn giao cho bạn hoặc đã đóng.");
    return;
  }
  if (purpose === "declare" || purpose === "seal_arrival" || purpose === "delivery") throw new ServiceError("Loại tệp không hợp lệ cho tài khoản này.", "forbidden");
  // R6: the inspection photo is the warehouse's evidence; drivers do not take it.
  if (purpose === "inspect" && !["staff", "manager", "admin"].includes(a.role)) throw new ServiceError("Loại tệp không hợp lệ cho tài khoản này.", "forbidden");
  // Plan 11: Ellie's receipt is taken by the courier of the trip (or the owner), on a box of that trip.
  if (purpose === "ellie_receipt" && (!owner.startsWith("box:") || !["driver", "admin"].includes(a.role))) throw new ServiceError("Loại tệp không hợp lệ cho tài khoản này.", "forbidden");
  if (a.role === "driver") {
    if (o.orderRow) {
      if (!inScope(a, o.agencyId) || !(await driverCanSeeOrder(q, a, o.orderRow))) throw NOT_FOUND();
      return;
    }
    if (o.boxRow) {
      // Ellie receipt is ONLY allowed once the box is actually loaded on the driver's active trip (not pending handover).
      if (purpose === "ellie_receipt") {
        if (!(await tripDriverOf(q, a.id, o.tripCode))) throw NOT_FOUND();
        return;
      }
      if (purpose === "incident" && (await driverCanSeeBox(q, a.id, o.boxRow))) return;
      throw NOT_FOUND();
    }
    if (o.bagRow) {
      if (purpose === "incident" && (await driverCanSeeBag(q, a.id, o.bagRow))) return;
      throw NOT_FOUND();
    }
    throw NOT_FOUND();
  }
  if (!inScope(a, o.agencyId)) throw NOT_FOUND();
  // G1: agency warehouse staff may only attach media to orders they can see, OR incident photos for an order
  // currently in a pending driver_agency handover to their own agency.
  if (a.role === "staff" && o.orderRow && !staffSeesRow(a, o.orderRow)) {
    if (purpose === "incident") {
      const pendingHo = await q.query(
        `select 1 from c_handover_items i join c_handovers h on h.id = i.handover_id join c_parcels p on i.subject = 'parcel:' || p.code
         where p.order_code = $1 and h.kind = 'driver_agency' and h.agency_id = $2 and h.status = 'pending' limit 1`,
        [String(o.orderRow.code), a.agencyId],
      );
      if (pendingHo.rows.length > 0) return;
    }
    throw NOT_FOUND();
  }
}

export async function recordMedia(db: Db, actor: Actor, m: { id: string; owner: string; purpose: Purpose; kind: "photo" | "video"; fileName: string; mime: string; sizeBytes: number; clientAt?: string | null }) {
  db = asActor(db, actor);
  const uploader = actor.type === "staff" ? actor.id : null;
  if (actor.type === "staff") await assertCanUpload(db, actor, m.owner, m.purpose);
  const ts = parseClientAt(m.clientAt ?? undefined);
  // The customer's declaration photos are capped per order. Counted under the order's row lock, so photos sent
  // in parallel cannot all pass a count taken before any of them was recorded (audit 21/11/2026).
  if (actor.type === "customer" && m.purpose === "declare") {
    return db.transaction(async (tx) => {
      await tx.query("select 1 from c_orders where code = $1 for update", [actor.orderCode]);
      const c = n((await tx.query<{ c: number }>("select count(*)::int as c from c_media where owner = $1 and purpose = 'declare' and purged_at is null", [m.owner])).rows[0].c);
      if (c >= CUSTOMER_DECLARE_PHOTOS) throw new ServiceError(`Mỗi đơn chỉ được tải tối đa ${CUSTOMER_DECLARE_PHOTOS} ảnh khai báo.`);
      return insertMedia(tx, m, null, ts);
    });
  }
  return insertMedia(db, m, uploader, ts);
}

export const CUSTOMER_DECLARE_PHOTOS = 15;

/* ---------------------------------------------- unfinished uploads (unit 03) */

// An upload is noted before its file can exist, so a file whose recording fails or never comes is found again.
export async function startUpload(q: Queryable, u: { id: string; owner: string; ext: string }) {
  await q.query("insert into c_media_uploads (id, owner, ext) values ($1,$2,$3) on conflict (id) do nothing", [u.id, u.owner, u.ext]);
}

// Deletes the stored file of an upload that will not be recorded. Only for a noted upload with no c_media row:
// a recorded file is never removed this way.
export async function abandonUpload(q: Queryable, id: string): Promise<boolean> {
  const row = (await q.query<{ owner: string; ext: string }>(
    "delete from c_media_uploads u where u.id = $1 and not exists (select 1 from c_media m where m.id = u.id) returning owner, ext", [id],
  )).rows[0];
  if (row) await removeCMedia(row.owner, id, row.ext);
  return Boolean(row);
}

// Blob upload tokens live 30 minutes; anything noted more than this long ago and still not recorded is an orphan.
export const UPLOAD_STALE_MS = 2 * 3_600_000;

export async function sweepUnfinishedUploads(q: Queryable, at: Date = now()): Promise<{ removed: number }> {
  q = asSystem(q); // cron sweep across every agency (unit 10b)
  const rows = (await q.query<{ id: string; owner: string; ext: string; recorded: boolean }>(
    `delete from c_media_uploads u where u.created_at < $1::timestamptz
     returning u.id, u.owner, u.ext, exists (select 1 from c_media m where m.id = u.id) as recorded`,
    [new Date(at.getTime() - UPLOAD_STALE_MS).toISOString()],
  )).rows;
  let removed = 0;
  for (const r of rows) if (!r.recorded) { await removeCMedia(r.owner, r.id, r.ext); removed++; }
  return { removed };
}

async function insertMedia(db: Queryable, m: { id: string; owner: string; purpose: Purpose; kind: "photo" | "video"; fileName: string; mime: string; sizeBytes: number }, uploader: number | null, ts: string | null) {
  // Idempotent on retry (e.g. step=finish network retry): if already recorded by this exact owner+uploader, succeed cleanly.
  const inserted = await db.query(
    `insert into c_media (id, owner, purpose, kind, file_name, mime, size_bytes, uploaded_by, client_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     on conflict (id) do nothing returning id`,
    [m.id, m.owner, m.purpose, m.kind, clean(m.fileName, 200), m.mime, m.sizeBytes, uploader, ts],
  );
  await db.query("delete from c_media_uploads where id = $1", [m.id]); // recorded: no longer an orphan candidate
  if (!inserted.rows.length) {
    const existing = (await db.query<{ owner: string; uploaded_by: number | null }>("select owner, uploaded_by from c_media where id = $1", [m.id])).rows[0];
    if (!existing || existing.owner !== m.owner || (existing.uploaded_by === null ? null : n(existing.uploaded_by)) !== uploader) {
      throw new ServiceError("Mã tệp đã tồn tại.", "conflict");
    }
  }
  return { id: m.id };
}

// Who may view a stored file. The partner only sees what it took itself (arrival seal, delivery, incident).
export async function mediaForViewer(q: Queryable, actor: Actor, id: string) {
  q = asActor(q, actor);
  if (actor.type !== "staff") throw NOT_FOUND();
  // Unit 04: the file row and its order/box/bag in one statement (a view was 5 round trips with the session and audit).
  type Row = { id: string; owner: string; purpose: string; mime: string; uploaded_by: number | null; order_row: Record<string, unknown> | null; box_row: Record<string, unknown> | null; bag_row: Record<string, unknown> | null };
  const m = (await q.query<Row>(
    `select m.id, m.owner, m.purpose, m.mime, m.uploaded_by,
       (select to_jsonb(x) from (select code, agency_id, status, send_mode, quote_confirmed_at, assigned_user_id, pic_user_id, created_by
          from c_orders where m.owner like 'order:%' and code = substr(m.owner, 7)) x) as order_row,
       (select to_jsonb(x) from (select code, agency_id, trip_code, status from c_boxes where m.owner like 'box:%' and code = substr(m.owner, 5)) x) as box_row,
       (select to_jsonb(x) from (select code, agency_id, trip_code, status from c_master_bags where m.owner like 'bag:%' and code = substr(m.owner, 5)) x) as bag_row
     from c_media m where m.id = $1`,
    [id],
  )).rows[0];
  if (!m) throw NOT_FOUND();
  const a = actor;
  if (a.role === "partner") {
    if (n(m.uploaded_by) !== a.id) throw NOT_FOUND();
  } else {
    const row = m.order_row ?? m.box_row ?? m.bag_row;
    if (!row) throw NOT_FOUND();
    const o = { agencyId: n(row.agency_id), orderRow: m.order_row ?? undefined, boxRow: m.box_row ?? undefined, bagRow: m.bag_row ?? undefined };
    if (a.role === "driver") {
      // Drivers see only media for orders/boxes/bags they actively hold or transport; access expires after handover.
      const allowedOwn = n(m.uploaded_by) === a.id;
      const allowedBoxOrBagSeal =
        (m.owner.startsWith("box:") && BOX_COURIER_PURPOSES.has(m.purpose)) ||
        (m.owner.startsWith("bag:") && m.purpose === "seal_departure");
      const activeScope = o.boxRow
        ? await driverCanSeeBox(q, a.id, o.boxRow)
        : o.bagRow
          ? await driverCanSeeBag(q, a.id, o.bagRow)
          : o.orderRow
            ? inScope(a, o.agencyId) && (await driverCanSeeOrder(q, a, o.orderRow))
            : false;
      if (!activeScope || (!allowedOwn && !allowedBoxOrBagSeal)) throw NOT_FOUND();
    } else {
      if (!inScope(a, o.agencyId)) throw NOT_FOUND();
      if (a.role === "staff" && o.orderRow) {
        if (!staffSeesRow(a, o.orderRow)) throw NOT_FOUND();
        // Blind-count protection (EGM #12): never serve customer declaration photos while counting!
        if (m.purpose === "declare" && ["received", "checking"].includes(String(o.orderRow.status))) throw NOT_FOUND();
      }
    }
  }
  return { id: m.id, owner: m.owner, purpose: m.purpose, mime: m.mime, uploaded_by: m.uploaded_by };
}

/* ------------------------------------------------------------ incidents */

// Resolve external box/bag code to canonical internal subject while blocking partner internal-code probing!
async function canonicalIncidentSubject(q: Queryable, a: StaffActor, raw: string): Promise<{ subject: string; displayCode: string }> {
  const trimmed = raw.trim();
  const idx = trimmed.indexOf(":");
  if (idx < 1) throw NOT_FOUND();
  const prefix = trimmed.slice(0, idx).toLowerCase();
  const code = trimmed.slice(idx + 1).trim().toUpperCase();
  if (prefix === "box") {
    const b = (await q.query<{ code: string; ext_code: string }>("select code, ext_code from c_boxes where code = $1 or ext_code = $1", [code])).rows[0];
    if (!b) throw NOT_FOUND();
    // Blind Shipping: partner MUST use ext_code only (rejecting internal agency-prefixed code eliminates enumeration oracle).
    if (a.role === "partner" && code === b.code) throw NOT_FOUND();
    return { subject: `box:${b.code}`, displayCode: a.role === "partner" ? b.ext_code : b.code };
  }
  if (prefix === "bag") {
    if (a.role === "partner") throw NOT_FOUND();
    const g = (await q.query<{ code: string }>("select code from c_master_bags where code = $1 or ext_code = $1", [code])).rows[0];
    if (!g) throw NOT_FOUND();
    return { subject: `bag:${g.code}`, displayCode: g.code };
  }
  if (prefix === "order") return { subject: `order:${code}`, displayCode: code };
  throw NOT_FOUND();
}

// "Báo sự cố" (plan 4.5): photo is mandatory; the stage and whoever holds the goods at that moment are
// locked onto the report automatically.
export async function reportIncident(db: Db, actor: Actor, input: { subject: string; type: string; note: string; mediaId: string }, opId?: string, clientAt?: string) {
  db = asActor(db, actor);
  const a = staff(actor, ["staff", "manager", "driver", "admin", "partner"]);
  const note = clean(input.note);
  if (!Object.hasOwn(INCIDENT_TYPE, input.type) || ["seal_mismatch", "count_mismatch"].includes(input.type)) throw new ServiceError("Chọn loại sự cố.");
  if (!note) throw new ServiceError("Mô tả sự cố.");
  if (!input.mediaId) throw new ServiceError("Bắt buộc chụp ảnh thực tế.");
  return run(db, a, "c.incident.opened", input.subject.split(":")[1] ?? null, async (tx) => {
    if (!(await claimClientOp(tx, a.id, opId, "incident", clientAt))) return { id: 0, replayed: true };
    const { subject } = await canonicalIncidentSubject(tx, a, input.subject);
    const o = await ownerAgency(tx, subject);
    if (!o) throw NOT_FOUND();
    await assertCanUpload(tx, a, subject, "incident");
    const m = await tx.query("select 1 from c_media where id = $1 and owner = $2 and uploaded_by = $3", [input.mediaId, subject, a.id]);
    if (!m.rows.length) throw new ServiceError("Ảnh sự cố phải do bạn chụp cho đúng đơn/thùng này.");
    let holderId: number | null = null;
    if (subject.startsWith("box:") || subject.startsWith("bag:")) {
      holderId = (await custodyOf(tx, subject))?.userId ?? null;
    } else {
      const orderCode = subject.slice(6);
      // Fix stale-PIC bug: if the order is already packed in a box (in_trip/handed/boxed), resolve current holder from the box first!
      const bx = (await tx.query<{ box_code: string }>(
        "select i.box_code from c_box_items i join c_boxes b on b.code = i.box_code where i.order_code = $1 order by case b.status when 'handed' then 0 when 'in_trip' then 1 when 'sealed' then 2 else 3 end limit 1",
        [orderCode],
      )).rows[0];
      if (bx) holderId = (await custodyOf(tx, `box:${bx.box_code}`))?.userId ?? null;
      if (holderId === null) {
        const p = (await tx.query<{ code: string }>("select code from c_parcels where order_code = $1 order by seq limit 1", [orderCode])).rows[0];
        holderId = p ? (await custodyOf(tx, `parcel:${p.code}`))?.userId ?? null : null;
      }
      if (holderId === null && o.orderRow?.pic_user_id) {
        holderId = n(o.orderRow.pic_user_id);
      }
    }
    const inc = (await tx.query<{ id: number }>(
      "insert into c_incidents (subject, agency_id, type, note, media_id, stage, holder_user_id, reported_by) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id",
      [subject, o.agencyId, input.type, note, input.mediaId, o.status, holderId, a.id],
    )).rows[0];
    await notify(tx, { agencyId: o.agencyId, kind: "incident", subject: subject.split(":")[1], message: `Sự cố ${INCIDENT_TYPE[input.type]} ở ${subject.split(":")[1]}: ${note}` });
    return { id: n(inc.id) };
  }, (r) => r);
}

export async function closeIncident(db: Db, actor: Actor, id: number, resolutionRaw: string) {
  db = asActor(db, actor);
  const a = staff(actor, ["manager", "admin"]);
  const resolution = clean(resolutionRaw);
  if (!resolution) throw new ServiceError("Ghi cách giải quyết.");
  return run(db, a, "c.incident.closed", null, async (tx) => {
    const i = (await tx.query<{ agency_id: number | null; status: string; type: string }>("select agency_id, status, type from c_incidents where id = $1 for update", [id])).rows[0];
    if (!i) throw NOT_FOUND();
    if (i.agency_id === null ? a.role !== "admin" : !inScope(a, n(i.agency_id))) throw NOT_FOUND();
    if (i.status !== "open") throw new ServiceError("Sự cố đã đóng.");
    const heldBoxes = (await tx.query<{ code: string }>("select code from c_boxes where status = 'held' and held_incident_id = $1", [id])).rows;
    if ((heldBoxes.length > 0 || i.type === "seal_mismatch") && a.role !== "admin") {
      throw new ServiceError("Chỉ chủ hệ thống mới được đóng sự cố lệch niêm phong hoặc mở khóa thùng bị giữ.", "forbidden");
    }
    await tx.query("update c_incidents set status = 'closed', closed_by = $2, closed_at = now(), resolution = $3 where id = $1", [id, a.id, resolution]);
    // H1.3: resolving the incident of a held box releases the box and unblocks its orders.
    for (const b of heldBoxes) {
      await releaseBox(tx, b.code, `Theo phiếu sự cố #${id}: ${resolution}`, a.id);
    }
    return { id };
  }, (r) => r);
}

export async function listIncidents(q: Queryable, actor: Actor, status: "open" | "closed" | "" = "open") {
  q = asActor(q, actor);
  const a = staff(actor, ["manager", "staff", "admin"]);
  const scope = agencyScope(a);
  const args: unknown[] = [];
  const where: string[] = [];
  if (scope !== null) { args.push(scope); where.push(`i.agency_id = $${args.length}`); }
  if (a.role === "staff") {
    args.push(a.id);
    const p = `$${args.length}`;
    where.push(`(i.subject not like 'order:%' or exists (select 1 from c_orders o where 'order:' || o.code = i.subject and ${staffSeesSql(p)}))`);
  }
  if (status) { args.push(status); where.push(`i.status = $${args.length}`); }
  const { rows } = await q.query<Record<string, unknown>>(
    `select i.*, ru.name as reporter, hu.name as holder from c_incidents i left join staff_users ru on ru.id = i.reported_by left join staff_users hu on hu.id = i.holder_user_id
     ${where.length ? `where ${where.join(" and ")}` : ""} order by i.id desc limit 300`, args,
  );
  return rows.map((i) => ({ id: n(i.id), subject: String(i.subject), type: String(i.type), typeVi: INCIDENT_TYPE[String(i.type)] ?? String(i.type), status: String(i.status), note: String(i.note), mediaId: (i.media_id as string) ?? null, stage: (i.stage as string) ?? null, reporter: (i.reporter as string) ?? "Hệ thống", holder: (i.holder as string) ?? null, openedAt: iso(i.opened_at)!, resolution: (i.resolution as string) ?? null }));
}
