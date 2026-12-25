import { normalizeOrderCode } from "@/lib/orderCode";
import { boxBillableKg } from "@/lib/c/labels";
import { now } from "../clock";
import { ServiceError, type Actor, type StaffActor } from "../audit";
import { type Db, type Queryable, asActor } from "../db";
import { holdBox } from "./held";
import { NOT_FOUND, claimClientOp, clean, sealKey, custodyOf, iso, loadOrder, n, notify, notifyMany, parseClientAt, receiveAllTakenInAgency, refreshOrdersBoxStatus, run, setCustodyMany, setOrderStatus, setOrdersStatus, staff } from "./core";

// Two-sided handover (plan G3): the giver lists what it hands over, the receiver scans each item and
// confirms. Until the receiver confirms, nothing changes hands. Missing items stay with the giver and
// open an incident. Only the customer → driver step is one-sided on screen: the customer's side is the
// pickup code shown on the customer's own link (decision Q6).

type Kind = "customer_driver" | "driver_agency" | "agency_trip" | "trip_partner";

/* ------------------------------------------------- customer → driver */

export async function pickup(db: Db, actor: Actor, rawCode: string, pickupCode: string, scanned: string[], opId?: string, clientAt?: string) {
  db = asActor(db, actor);
  // Plan 09 R2: the driver takes goods at the customer; for "tự mang tới" the agency counter staff do.
  const a = staff(actor, ["driver", "staff", "manager"]);
  if (!a.agencyId) throw new ServiceError(a.role === "driver" ? "Tài xế gom chưa được gán đại lý." : "Tài khoản chưa được gán đại lý.", "forbidden");
  const code = normalizeOrderCode(rawCode);
  return run(db, a, "c.handover.pickup", code, async (tx) => {
    if (!(await claimClientOp(tx, a.id, opId, "pickup", clientAt))) return { handoverId: 0, received: 0, missing: [] as string[], replayed: true };
    const o = await loadOrder(tx, a, code, true);
    if (o.status !== "declared") throw new ServiceError("Đơn chưa khai xong hoặc đã được nhận.");
    if (o.quote_confirmed_at === null) throw new ServiceError(o.quoted_at === null ? "Đơn chưa được báo giá. Báo giá và chờ khách xác nhận trước khi nhận hàng." : "Khách chưa xác nhận báo giá, chưa nhận hàng được.", "not_confirmed");
    const dropoff = o.send_mode === "dropoff";
    if (dropoff && a.role === "driver") throw new ServiceError("Khách chọn tự mang hàng tới đại lý, tài xế không nhận đơn này.", "forbidden");
    if (!dropoff && a.role !== "driver") throw new ServiceError("Khách chọn tài xế tới lấy. Nếu khách đổi ý và mang tới quầy, khách sửa \"Cách gửi hàng\" trên link rồi đại lý báo giá lại.", "forbidden");
    if (String(o.pickup_code) !== String(pickupCode).trim()) throw new ServiceError("Mã nhận hàng không đúng. Quét lại mã QR trên điện thoại của khách.");
    const parcels = (await tx.query<{ code: string }>("select code from c_parcels where order_code = $1 order by seq", [code])).rows.map((p) => p.code);
    const got = new Set(scanned.map((s) => s.trim().toUpperCase()));
    const unknown = [...got].filter((s) => !parcels.includes(s));
    if (unknown.length) throw new ServiceError(`Mã không thuộc đơn này: ${unknown.join(", ")}`);
    if (got.size === 0) throw new ServiceError("Quét ít nhất một kiện.");
    const h = (await tx.query<{ id: number }>(
      `insert into c_handovers (kind, agency_id, order_code, to_user_id, status, created_by, confirmed_by, confirmed_at)
       values ($4, $1, $2, $3, 'confirmed', $3, $3, now()) returning id`,
      [n(o.agency_id), code, a.id, dropoff ? "customer_agency" : "customer_driver"],
    )).rows[0];
    const missing = parcels.filter((p) => !got.has(p));
    await tx.query(
      `insert into c_handover_items (handover_id, subject, received, received_at)
       select $1, 'parcel:' || p, p = any($3::text[]), case when p = any($3::text[]) then $4::timestamptz end from unnest($2::text[]) as p`,
      [h.id, parcels, [...got], new Date().toISOString()],
    );
    await setCustodyMany(tx, parcels.filter((p) => got.has(p)).map((p) => `parcel:${p}`), { kind: "user", userId: a.id }, { reason: dropoff ? "counter_dropoff" : "pickup", handoverId: n(h.id) });
    if (missing.length) {
      await blockForMissing(tx, [{ o, reason: `Thiếu kiện khi nhận từ khách: ${missing.join(", ")}` }], dropoff ? "received" : "picked_up", a);
    } else {
      await setOrderStatus(tx, code, dropoff ? "received" : "picked_up");
    }
    // At the counter the goods are in the agency straight away; the receiving account is responsible (PIC).
    if (dropoff) await tx.query("update c_orders set pic_user_id = $2 where code = $1", [code, a.id]);
    return { handoverId: n(h.id), received: got.size, missing, replayed: false };
  }, (r) => r);
}

// Blocks orders with missing parcels: one status update, one incident insert, one notification insert.
async function blockForMissing(tx: Queryable, list: { o: Record<string, unknown>; reason: string }[], next: string, a: StaffActor) {
  if (!list.length) return;
  const codes = list.map((x) => String(x.o.code));
  const reasons = list.map((x) => x.reason);
  // $4 is the reasons array, in the same order as the codes in $1.
  await setOrdersStatus(tx, codes, "blocked", "blocked_next = $3, block_reason = ($4::text[])[array_position($1::text[], code)]", [next, reasons]);
  await tx.query(
    `insert into c_incidents (subject, agency_id, type, note, stage, holder_user_id, reported_by)
     select 'order:' || c, ag, 'missing', r, st, $5, $5 from unnest($1::text[], $2::int[], $3::text[], $4::text[]) as x(c, ag, r, st)`,
    [codes, list.map((x) => n(x.o.agency_id)), reasons, list.map((x) => String(x.o.status)), a.id],
  );
  await notifyMany(tx, list.map(({ o, reason }) => ({ agencyId: n(o.agency_id), kind: "blocked", subject: String(o.code), message: `Đơn ${o.code} bị chặn: ${reason}.` })));
}

/* ------------------------------------------------------ create */

export async function createHandover(db: Db, actor: Actor, input: { kind: Exclude<Kind, "customer_driver">; subjects: string[]; tripCode?: string }) {
  db = asActor(db, actor);
  const a = staff(actor, ["driver", "staff", "manager", "admin"]);
  // Sort deterministically before row locking to avoid AB-BA deadlocks under concurrency.
  const rawSubjects = [...new Set(input.subjects.map((s) => s.trim()))].filter(Boolean).sort();
  if (!rawSubjects.length) throw new ServiceError("Chọn ít nhất một kiện, thùng hoặc bao tổng.");
  return run(db, a, "c.handover.created", input.tripCode ?? null, async (tx) => {
    // Validate role & trip ownership BEFORE expanding any bag: subjects (eliminates driver bag existence oracle).
    let agencyId: number | null = null;
    let toUser: number | null = null;
    let tripCode: string | null = null;
    let tripRow: { code: string; status: string; driver_id: number; partner_id: number; route_id: number } | null = null;

    if (input.kind === "driver_agency") {
      if (a.role !== "driver" || !a.agencyId) throw new ServiceError("Chỉ tài xế gom của đại lý tạo được bàn giao này.", "forbidden");
      agencyId = a.agencyId;
    } else if (input.kind === "agency_trip") {
      if (!["staff", "manager"].includes(a.role)) throw new ServiceError("Chỉ kho đại lý tạo được bàn giao này.", "forbidden");
      tripRow = await loadTrip(tx, String(input.tripCode ?? ""));
      if (tripRow.status !== "loading") throw new ServiceError("Chuyến không còn nhận hàng.");
      agencyId = a.agencyId as number;
      toUser = n(tripRow.driver_id);
      tripCode = tripRow.code;
    } else if (input.kind === "trip_partner") {
      tripRow = await loadTrip(tx, String(input.tripCode ?? ""));
      if (a.role !== "admin" && n(tripRow.driver_id) !== a.id) throw new ServiceError("Chỉ tài xế của chuyến hoặc chủ hệ thống tạo được bàn giao này.", "forbidden");
      if (tripRow.status !== "loading") throw new ServiceError("Chuyến đã giao xong hoặc đã đóng.");
      if (!tripRow.partner_id) throw new ServiceError("Chuyến quốc tế không dùng bàn giao cổng đối tác; hãy dùng nút Giao hãng.");
      toUser = n(tripRow.partner_id);
      tripCode = tripRow.code;
    } else {
      throw new ServiceError("Loại bàn giao không hợp lệ.");
    }

    // Expand any SPX Master Bags (`bag:BG-...`) into their contained boxes AFTER scope & trip checks.
    const subjects: string[] = [];
    const seenSub = new Set<string>();
    const fromBag = new Set<string>();
    for (const s of rawSubjects) {
      if (s.startsWith("bag:")) {
        if (input.kind === "driver_agency") throw new ServiceError("Chỉ bàn giao kiện.");
        const bagCode = s.slice(4).toUpperCase();
        const bag = (await tx.query<{ code: string; status: string; agency_id: number; route_id: number; trip_code: string | null }>(
          "select code, status, agency_id, route_id, trip_code from c_master_bags where code = $1 or ext_code = $1 for update",
          [bagCode],
        )).rows[0];
        // Strict scope check BEFORE revealing contained box codes (prevents cross-agency enumeration).
        const bagAllowed = bag && (
          a.role === "admin"
            ? true
            : a.role === "driver"
              ? Boolean(input.kind === "trip_partner" && bag.trip_code && bag.trip_code === tripCode)
              : a.agencyId !== null && n(bag.agency_id) === a.agencyId
        );
        if (!bagAllowed || bag.status === "open") throw new ServiceError(`Bao tổng ${bagCode} chưa niêm phong hoặc không thuộc quyền thao tác của bạn.`);
        const expectedBoxStatus = input.kind === "agency_trip" ? "sealed" : "in_trip";
        const bxRows = (await tx.query<{ code: string }>(
          "select code from c_boxes where bag_code = $1 and status = $2 order by code for update",
          [bag.code, expectedBoxStatus],
        )).rows;
        if (!bxRows.length) throw new ServiceError(`Bao tổng ${bag.code} không có thùng nào đủ điều kiện bàn giao.`);
        for (const bx of bxRows) {
          const sub = `box:${bx.code}`;
          fromBag.add(sub);
          if (!seenSub.has(sub)) { seenSub.add(sub); subjects.push(sub); }
        }
      } else if (!seenSub.has(s)) {
        seenSub.add(s);
        subjects.push(s);
      }
    }
    subjects.sort();

    if (input.kind === "driver_agency") {
      for (const s of subjects) {
        if (!s.startsWith("parcel:")) throw new ServiceError("Chỉ bàn giao kiện.");
        const c = await custodyOf(tx, s);
        if (!c || c.userId !== a.id) throw new ServiceError(`Bạn không đang giữ ${s.slice(7)}.`);
      }
    } else if (input.kind === "agency_trip" && tripRow) {
      for (const s of subjects) {
        if (!s.startsWith("box:")) throw new ServiceError("Chỉ bàn giao thùng.");
        const b = (await tx.query<{ status: string; agency_id: number; route_id: number; bag_code: string | null }>(
          "select status, agency_id, route_id, bag_code from c_boxes where code = $1 for update",
          [s.slice(4)],
        )).rows[0];
        if (!b || n(b.agency_id) !== agencyId) throw new ServiceError(`Không tìm thấy thùng ${s.slice(4)} của đại lý.`);
        if (b.status !== "sealed") throw new ServiceError(`Thùng ${s.slice(4)} chưa niêm phong (bắt buộc ảnh niêm phong trước khi lên xe).`);
        if (n(b.route_id) !== n(tripRow.route_id)) throw new ServiceError(`Thùng ${s.slice(4)} khác tuyến với chuyến.`);
        if (b.bag_code && !fromBag.has(s)) {
          const g = (await tx.query<{ status: string }>("select status from c_master_bags where code = $1", [b.bag_code])).rows[0];
          if (g && (g.status === "open" || g.status === "sealed")) {
            throw new ServiceError(`Thùng ${s.slice(4)} đang nằm trong bao tổng ${b.bag_code} (${g.status === "open" ? "chưa niêm phong" : "đã niêm phong"}); hãy bàn giao theo bao tổng hoặc tách khỏi bao trước.`);
          }
        }
      }
    } else if (input.kind === "trip_partner" && tripRow) {
      for (const s of subjects) {
        const b = (await tx.query<{ status: string; trip_code: string | null }>("select status, trip_code from c_boxes where code = $1 for update", [s.slice(4)])).rows[0];
        if (!s.startsWith("box:") || !b || b.trip_code !== tripRow.code || b.status !== "in_trip") throw new ServiceError(`Thùng ${s.slice(4)} không ở trên chuyến này.`);
        if (a.role !== "admin") {
          const c = await custodyOf(tx, s);
          if (!c || c.userId !== a.id) throw new ServiceError(`Bạn không đang giữ thùng ${s.slice(4)}.`);
        }
      }
    }
    // The "busy" check below only locks slips that already exist, so a double submit of the same parcels could make
    // two pending slips (review 2026-12-05). Advisory locks per subject, sorted: confirmHandover never takes them,
    // so no lock cycle with its handover → custody → box order (row locks on custody here deadlocked with it).
    await tx.query("select pg_advisory_xact_lock(hashtext('ho:' || s)) from (select unnest($1::text[]) as s order by 1) t", [subjects]);
    for (const s of subjects) {
      const busy = await tx.query("select 1 from c_handover_items i join c_handovers h on h.id = i.handover_id where i.subject = $1 and h.status = 'pending' for update of h", [s]);
      if (busy.rows.length) throw new ServiceError(`${s.split(":")[1]} đang nằm trong một bàn giao khác chưa xác nhận.`);
    }
    const h = (await tx.query<{ id: number }>(
      "insert into c_handovers (kind, agency_id, trip_code, from_user_id, to_user_id, created_by) values ($1,$2,$3,$4,$5,$4) returning id",
      [input.kind, agencyId, tripCode, a.id, toUser],
    )).rows[0];
    for (const s of subjects) await tx.query("insert into c_handover_items (handover_id, subject) values ($1,$2)", [h.id, s]);
    const toEmail = toUser
      ? (await tx.query<{ email: string }>("select email from staff_users where id = $1", [toUser])).rows[0]?.email ?? null
      : null;
    await notify(tx, {
      agencyId: input.kind === "driver_agency" ? agencyId : null,
      userId: toUser,
      kind: "handover",
      subject: `HO:${h.id}`,
      message: `Có bàn giao #${h.id} chờ bạn xác nhận (${subjects.length} mục).`,
      toEmail,
    });
    return { id: n(h.id) };
  }, (r) => r);
}

async function loadTrip(q: Queryable, code: string) {
  const t = (await q.query<{ code: string; status: string; driver_id: number; partner_id: number; route_id: number }>("select * from c_trips where code = $1", [code.trim().toUpperCase()])).rows[0];
  if (!t) throw new ServiceError("Không tìm thấy chuyến.", "not_found");
  return t;
}

/* ------------------------------------------------------- read */

type HRow = { id: number; kind: Kind; agency_id: number | null; trip_code: string | null; from_user_id: number | null; to_user_id: number | null; status: string; created_at: unknown; confirmed_at: unknown; created_by: number };

function canReceive(a: StaffActor, h: HRow): boolean {
  if (h.kind === "driver_agency") return ["staff", "manager"].includes(a.role) && a.agencyId === h.agency_id;
  return h.to_user_id === a.id;
}

// After a handover closes, the driver keeps seeing it this long: the page the driver is on reloads right after
// the confirm, and showed "not found / no permission" although the confirm worked (E2E audit 21/11/2026).
export const DRIVER_AFTER_CLOSE_MS = 30 * 60_000;

function canSee(a: StaffActor, h: HRow): boolean {
  if (a.role === "admin") return true;
  // Driver access to handover details auto-expires shortly after the handover is confirmed, and at once when
  // it is cancelled.
  if (a.role === "driver" && h.status !== "pending") {
    const closedAt = h.status === "confirmed" && h.confirmed_at ? new Date(h.confirmed_at as string | Date).getTime() : NaN;
    if (!(now().getTime() - closedAt < DRIVER_AFTER_CLOSE_MS)) return false;
  }
  if (a.role === "manager" && h.agency_id !== null && h.agency_id === a.agencyId) return true;
  if (h.from_user_id === a.id || h.created_by === a.id) return true;
  return canReceive(a, h);
}

async function loadHandover(q: Queryable, a: StaffActor, id: number, forUpdate = false): Promise<HRow> {
  const h = (await q.query<HRow>(`select * from c_handovers where id = $1${forUpdate ? " for update" : ""}`, [Number(id)])).rows[0];
  if (!h) throw NOT_FOUND();
  h.agency_id = h.agency_id === null ? null : n(h.agency_id);
  h.to_user_id = h.to_user_id === null ? null : n(h.to_user_id);
  h.from_user_id = h.from_user_id === null ? null : n(h.from_user_id);
  h.created_by = n(h.created_by);
  if (!canSee(a, h)) throw NOT_FOUND();
  return h;
}

// For the partner the view is reduced to external box codes (blind shipping, plan G6.5).
export async function handoverView(q: Queryable, actor: Actor, id: number) {
  q = asActor(q, actor);
  const a = staff(actor, ["driver", "staff", "manager", "admin", "partner"]);
  const h = await loadHandover(q, a, id);
  const partner = a.role === "partner";
  const names = (await q.query<{ id: number; name: string }>("select id, name from staff_users where id = any($1)", [[h.from_user_id ?? 0, h.to_user_id ?? 0]])).rows;
  const nameOf = (uid: number | null) => names.find((x) => n(x.id) === uid)?.name ?? null;
  const rawItems = (await q.query<{ subject: string; received: boolean; client_at: unknown }>(
    "select subject, received, client_at from c_handover_items where handover_id = $1 order by subject",
    [h.id],
  )).rows;

  // SWE optimization: batch box + order lookups instead of per-item N+1 queries.
  const boxCodes = rawItems.filter((it) => it.subject.startsWith("box:")).map((it) => it.subject.slice(4));
  const boxMap = new Map<string, Record<string, unknown>>();
  const boxOrdersMap = new Map<string, { code: string; parcels: number }[]>();
  if (boxCodes.length) {
    for (const r of (await q.query<Record<string, unknown>>(
      "select b.code, b.ext_code, b.seal_no, b.arrival_seal_no, b.status, b.bag_code, a.code as agency_code, a.name as agency_name from c_boxes b join agencies a on a.id = b.agency_id where b.code = any($1::text[])",
      [boxCodes],
    )).rows) {
      boxMap.set(String(r.code), r);
    }
    if (!partner) {
      for (const r of (await q.query<{ box_code: string; order_code: string; parcels: number }>(
        "select box_code, order_code, parcels from c_box_items where box_code = any($1::text[]) order by order_code",
        [boxCodes],
      )).rows) {
        const list = boxOrdersMap.get(r.box_code) ?? [];
        list.push({ code: r.order_code, parcels: n(r.parcels) });
        boxOrdersMap.set(r.box_code, list);
      }
    }
  }

  const items = [];
  for (const it of rawItems) {
    const [type, code] = it.subject.split(":");
    if (type === "box") {
      const b = boxMap.get(code)!;
      if (partner) {
        items.push({
          key: String(b.ext_code), label: String(b.ext_code), received: it.received,
          detail: null as string | null, arrivalSealNo: (b.arrival_seal_no as string) ?? null,
          ordersList: [] as { code: string; parcels: number }[], totalParcels: 0,
          agencyLabel: null as string | null, bagCode: null as string | null, clientAt: iso(it.client_at),
        });
      } else {
        const ordList = boxOrdersMap.get(code) ?? [];
        const totalParcels = ordList.reduce((sum, x) => sum + x.parcels, 0);
        const ordStr = ordList.map((x) => `${x.code} (${x.parcels} kiện)`).join(", ");
        items.push({
          key: code, label: `${code} (${b.ext_code})`, received: it.received,
          detail: `Đại lý ${b.agency_code} (${b.agency_name}) · ${ordList.length} đơn / ${totalParcels} kiện: ${ordStr}`,
          arrivalSealNo: (b.arrival_seal_no as string) ?? null,
          ordersList: ordList, totalParcels,
          agencyLabel: `Đại lý ${b.agency_code} (${b.agency_name})`,
          bagCode: (b.bag_code as string) ?? null, clientAt: iso(it.client_at),
        });
      }
    } else {
      items.push({
        key: code, label: code, received: it.received, detail: `Đơn ${code.replace(/-P\d+$/, "")}`,
        arrivalSealNo: null, ordersList: [], totalParcels: 1, agencyLabel: null, bagCode: null, clientAt: iso(it.client_at),
      });
    }
  }
  return {
    id: h.id, kind: h.kind, status: h.status, tripCode: h.trip_code,
    from: partner ? null : nameOf(h.from_user_id), to: nameOf(h.to_user_id),
    createdAt: iso(h.created_at)!, confirmedAt: iso(h.confirmed_at),
    canReceive: h.status === "pending" && canReceive(a, h),
    // Same rule as cancelHandover: the person who made the slip, or the owner.
    canCancel: h.status === "pending" && (h.from_user_id === a.id || a.role === "admin"),
    items,
  };
}

export async function myPendingHandovers(q: Queryable, actor: Actor) {
  q = asActor(q, actor);
  const a = staff(actor, ["driver", "staff", "manager", "admin", "partner"]);
  const { rows } = await q.query<HRow & { items: number }>(
    `select h.*, (select count(*)::int from c_handover_items i where i.handover_id = h.id) as items from c_handovers h
     where h.status = 'pending' and (h.to_user_id = $1 or h.from_user_id = $1 or (h.kind = 'driver_agency' and h.agency_id = $2 and $3) or $4)
     order by h.created_at desc limit 100`,
    [a.id, a.agencyId ?? -1, ["staff", "manager"].includes(a.role), a.role === "admin"],
  );
  return rows.map((h) => ({ id: n(h.id), kind: h.kind, tripCode: h.trip_code, items: n(h.items), createdAt: iso(h.created_at)!, mine: n(h.from_user_id) === a.id, toMe: canReceive(a, { ...h, agency_id: h.agency_id === null ? null : n(h.agency_id), to_user_id: h.to_user_id === null ? null : n(h.to_user_id) }) }));
}

/* ------------------------------------------------------- receive */

// The receiver scans one item. For the partner: external box code + arrival seal number + photo.
export async function receiveItem(db: Db, actor: Actor, id: number, scannedRaw: string, arrival?: { sealNo: string; mediaId: string }, opId?: string, clientAt?: string) {
  db = asActor(db, actor);
  const a = staff(actor, ["driver", "staff", "manager", "partner"]);
  const scanned = scannedRaw.trim().toUpperCase();
  const ts = parseClientAt(clientAt);
  return run(db, a, "c.handover.scanned", `HO:${id}`, async (tx) => {
    if (!(await claimClientOp(tx, a.id, opId, "handover_receive", clientAt))) {
      // The first send may have held the box (wrong seal) and only its reply was lost: say so again.
      const box = (await tx.query<{ status: string }>("select status from c_boxes where code = $1 or ext_code = $1", [scanned])).rows[0];
      return { subject: scanned, replayed: true, held: box?.status === "held" };
    }
    const h = await loadHandover(tx, a, id, true);
    if (h.status !== "pending" || !canReceive(a, h)) throw new ServiceError("Bạn không phải bên nhận của bàn giao này, hoặc bàn giao đã đóng.", "forbidden");
    let subject: string;
    let held = false; // unit 06: a wrong seal holds the box; the receiver's screen must say so
    if (h.kind === "driver_agency") subject = `parcel:${scanned}`;
    else {
      // SPX Master Bag 1-scan receive on agency_trip: scanning the master bag code marks all its boxes in this handover received!
      if (h.kind === "agency_trip") {
        const bagLookup = scanned.startsWith("BAG:") ? scanned.slice(4) : scanned;
        const bag = (await tx.query<{ code: string }>("select code from c_master_bags where code = $1 or ext_code = $1", [bagLookup])).rows[0];
        if (bag) {
          const updated = await tx.query<{ subject: string }>(
            `update c_handover_items i
             set received = true, received_at = now(), client_at = coalesce($3, client_at)
             from c_boxes b
             where i.handover_id = $1 and i.subject = 'box:' || b.code and b.bag_code = $2
             returning i.subject`,
            [h.id, bag.code, ts],
          );
          if (!updated.rows.length) throw new ServiceError("Mã không thuộc bàn giao này.");
          return { subject: bag.code };
        }
      }
      const b = (await tx.query<{ code: string; seal_no: string; agency_id: number; status: string }>(
        "select code, seal_no, agency_id, status from c_boxes where code = $1 or ext_code = $1 for update",
        [scanned],
      )).rows[0];
      if (!b || (a.role === "partner" && scanned === b.code)) throw new ServiceError("Mã không thuộc bàn giao này.");
      subject = `box:${b.code}`;
      if (h.kind === "trip_partner") {
        const existingItem = (await tx.query<{ received: boolean }>(
          "select received from c_handover_items where handover_id = $1 and subject = $2 for update",
          [h.id, subject],
        )).rows[0];
        if (!existingItem) throw new ServiceError("Mã không thuộc bàn giao này.");
        // Idempotency (EGM #5): re-scanning an already received or already held box must NOT overwrite arrival seal or duplicate incidents!
        if (existingItem.received || b.status === "held") {
          return { subject: a.role === "partner" ? scanned : b.code, held: b.status === "held" };
        }
        const sealNo = clean(arrival?.sealNo ?? "", 60);
        if (!sealNo || !arrival?.mediaId) throw new ServiceError("Nhập số niêm phong và chụp ảnh niêm phong trước khi mở thùng.");
        const m = await tx.query("select 1 from c_media where id = $1 and owner = $2 and purpose = 'seal_arrival' and uploaded_by = $3", [arrival.mediaId, subject, a.id]);
        if (!m.rows.length) throw new ServiceError("Chưa có ảnh niêm phong đầu đến cho thùng này.");
        await tx.query("update c_boxes set arrival_seal_no = $2, arrival_at = now(), arrival_by = $3 where code = $1", [b.code, sealNo, a.id]);
        if (sealKey(sealNo) !== sealKey(String(b.seal_no))) {
          // Security review 20/11/2026: a wrong seal means the box may have been opened on the way, so it
          // is HELD like a missing box (it used to be logged only, and the goods travelled on).
          const inc = (await tx.query<{ id: number }>("insert into c_incidents (subject, agency_id, type, note, stage, holder_user_id, reported_by, media_id) values ($1,$2,'seal_mismatch',$3,'trip_partner',$4,$5,$6) returning id", [
            subject, n(b.agency_id), `Số niêm phong lúc đến (${sealNo}) khác lúc đi (${String(b.seal_no)}).`, h.from_user_id, a.id, arrival.mediaId,
          ])).rows[0];
          await holdBox(tx, b.code, {
            tripCode: h.trip_code, stage: h.kind, incidentId: n(inc.id),
            reason: `Thùng ${b.code}: số niêm phong lúc đến (${sealNo}) khác lúc đi (${String(b.seal_no)}). Có thể đã bị mở trên đường.`,
          });
          held = true;
        }
      }
    }
    const r = await tx.query("update c_handover_items set received = true, received_at = now(), client_at = coalesce($3, client_at) where handover_id = $1 and subject = $2 returning subject", [h.id, subject, ts]);
    if (!r.rows.length) throw new ServiceError("Mã không thuộc bàn giao này.");
    return { subject: a.role === "partner" ? scanned : subject.split(":")[1], held };
  }, (r) => r);
}

// Receiver confirms. Missing items need an explicit "confirm with missing", stay with the giver and open incidents.
export async function confirmHandover(db: Db, actor: Actor, id: number, input: { allowMissing: boolean; note?: string }, opId?: string, clientAt?: string) {
  db = asActor(db, actor);
  const a = staff(actor, ["driver", "staff", "manager", "partner"]);
  return run(db, a, "c.handover.confirmed", `HO:${id}`, async (tx): Promise<{ received: number; missing: string[] | number; notLoaded?: string[]; replayed?: true }> => {
    if (!(await claimClientOp(tx, a.id, opId, "handover_confirm", clientAt))) return { received: 0, missing: [], replayed: true };
    const h = await loadHandover(tx, a, id, true);
    if (h.status !== "pending" || !canReceive(a, h)) throw new ServiceError("Bạn không phải bên nhận của bàn giao này, hoặc bàn giao đã đóng.", "forbidden");
    // Audit 21/11/2026: the trip may have moved on while this handover waited (handed to the partner, closed).
    // Loading a box onto a finished trip put goods on a closed trip and reopened it.
    if (h.trip_code) {
      const t = (await tx.query<{ status: string }>("select status from c_trips where code = $1 for update", [h.trip_code])).rows[0];
      if (t?.status !== "loading") throw new ServiceError("Chuyến đã giao xong hoặc đã đóng, bàn giao này không còn dùng được. Người tạo hãy hủy nó.");
    }
    const items = (await tx.query<{ subject: string; received: boolean }>("select subject, received from c_handover_items where handover_id = $1", [h.id])).rows;
    const got = items.filter((i) => i.received).map((i) => i.subject);
    const missing = items.filter((i) => !i.received).map((i) => i.subject);
    if (!got.length) throw new ServiceError("Chưa quét mục nào.");
    if (missing.length && !input.allowMissing) {
      if (a.role === "partner") {
        throw new ServiceError(`Còn thiếu ${missing.length} thùng. Quét đủ, hoặc xác nhận "nhận thiếu" để lập sự cố.`, "missing");
      }
      const names = missing.map((m) => m.split(":")[1]).join(", ");
      throw new ServiceError(`Còn thiếu ${missing.length} mục (${names}). Quét đủ, hoặc xác nhận "nhận thiếu" để lập sự cố.`, "missing");
    }
    await tx.query("update c_handovers set status = 'confirmed', confirmed_by = $2, confirmed_at = now(), note = $3 where id = $1", [h.id, a.id, clean(input.note ?? "") || null]);
    const why = { reason: `handover_${h.kind}`, handoverId: n(h.id), tripCode: h.trip_code ?? null };
    let notLoaded: string[] = [];
    // trip_partner and agency_trip move custody only for goods that really moved (a held or no longer sealed box stays
    // with the warehouse; audit 2026-12-06), so their custody is set below, after the boxes are updated.
    if (h.kind !== "trip_partner" && h.kind !== "agency_trip") await setCustodyMany(tx, got, { kind: "user", userId: a.id }, why);

    // Unit 02: every step below is one statement per table for the whole handover. Rows are locked in a fixed
    // order (orders by code, then boxes) so two confirms touching the same goods cannot deadlock.
    if (h.kind === "driver_agency") {
      const orderOf = (s: string) => s.slice(7).replace(/-P\d+$/, "");
      const orders = [...new Set(items.map((i) => orderOf(i.subject)))].sort();
      const picked = (await tx.query<Record<string, unknown>>("select * from c_orders where code = any($1::text[]) order by code for update", [orders])).rows
        .filter((o) => o.status === "picked_up");
      const pickedCodes = picked.map((o) => String(o.code));
      // The account that received the goods is responsible for the order (PIC).
      if (pickedCodes.length) await tx.query("update c_orders set pic_user_id = $2 where code = any($1::text[])", [pickedCodes, a.id]);
      const received = await receiveAllTakenInAgency(tx, pickedCodes, a.id);
      const lostOf = (o: Record<string, unknown>) => missing.filter((m) => orderOf(m) === o.code).map((m) => m.slice(7));
      await blockForMissing(tx, picked.filter((o) => !received.has(String(o.code)) && lostOf(o).length).map((o) => ({
        o, reason: `Thiếu kiện khi tài xế bàn giao về kho: ${lostOf(o).join(", ")}`,
      })), "received", a);
    }
    if (h.kind === "agency_trip" || h.kind === "trip_partner") {
      const boxCodes = got.map((s) => s.slice(4)).sort();
      const boxItems = (await tx.query<{ box_code: string; order_code: string }>("select box_code, order_code from c_box_items where box_code = any($1::text[])", [boxCodes])).rows;
      await tx.query("select 1 from c_orders where code = any($1::text[]) order by code for update", [[...new Set(boxItems.map((r) => r.order_code))]]);
      const ordersOf = (boxes: string[]) => [...new Set(boxItems.filter((r) => boxes.includes(r.box_code)).map((r) => r.order_code))];
      if (h.kind === "agency_trip") {
        const route = (await tx.query<{ divisor: number; rate_per_kg_vnd: number }>("select r.divisor, r.rate_per_kg_vnd from c_trips t join routes r on r.id = t.route_id where t.code = $1", [h.trip_code])).rows[0];
        const moved = (await tx.query<Record<string, unknown>>("update c_boxes set status = 'in_trip', trip_code = $2 where code = any($1::text[]) and status = 'sealed' returning *", [boxCodes, h.trip_code])).rows
          .sort((x, y) => String(x.code).localeCompare(String(y.code)));
        // A box that stopped being sealed while this slip waited is reported, not silently skipped.
        notLoaded = boxCodes.filter((c) => !moved.some((b) => b.code === c));
        await setCustodyMany(tx, got.filter((x) => !x.startsWith("bag:") && !notLoaded.includes(x.split(":")[1])), { kind: "user", userId: a.id }, why); // bags: below, once all their boxes are loaded
        // Ledger 2: freight per box on the billable weight (larger of actual and volumetric).
        const freight = moved.map((b) => {
          const kg = boxBillableKg(n(b.weight_kg), n(b.l), n(b.w), n(b.h), n(route.divisor));
          return { agencyId: n(b.agency_id), amount: Math.ceil(kg * n(route.rate_per_kg_vnd)), box: String(b.code), kg, note: `${kg} kg × ${n(route.rate_per_kg_vnd).toLocaleString("vi-VN")} ₫/kg` };
        }).filter((f) => f.amount > 0);
        if (freight.length) {
          await tx.query(
            `insert into c_ledger_agency (agency_id, kind, amount_vnd, trip_code, box_code, note, recorded_by, billable_kg, rate_per_kg_vnd)
             select ag, 'freight', amt, $5, box, note, $6, kg, $8 from unnest($1::int[], $2::int[], $3::text[], $4::text[], $7::numeric[]) as x(ag, amt, box, note, kg)`,
            [freight.map((f) => f.agencyId), freight.map((f) => f.amount), freight.map((f) => f.box), freight.map((f) => f.note), h.trip_code, a.id, freight.map((f) => f.kg), n(route.rate_per_kg_vnd)],
          );
        }
        await refreshOrdersBoxStatus(tx, ordersOf(moved.map((b) => String(b.code))));
        // A bag moves only when ALL its boxes are in_trip on THIS EXACT trip (prevents cross-trip bag corruption!).
        const bags = await bagsWhereAll(tx, moved, "status = 'in_trip' and trip_code is not distinct from $2", [h.trip_code]);
        if (bags.length) {
          await tx.query("update c_master_bags set status = 'in_trip', trip_code = $2 where code = any($1::text[]) and status = 'sealed'", [bags, h.trip_code]);
          await setCustodyMany(tx, bags.map((b) => `bag:${b}`), { kind: "user", userId: a.id }, why);
        }
      } else {
        // Security: never overwrite a 'held' box (e.g. arrival seal mismatch) back to 'handed', and never transfer its custody!
        const moved = (await tx.query<{ code: string; bag_code: string | null }>("update c_boxes set status = 'handed' where code = any($1::text[]) and status <> 'held' returning code, bag_code", [boxCodes])).rows;
        await setCustodyMany(tx, moved.map((b) => `box:${b.code}`), { kind: "user", userId: a.id }, why);
        const bags = await bagsWhereAll(tx, moved, "status = 'handed'", []);
        if (bags.length) {
          await tx.query("update c_master_bags set status = 'handed' where code = any($1::text[])", [bags]);
          await setCustodyMany(tx, bags.map((b) => `bag:${b}`), { kind: "user", userId: a.id }, why);
        }
        await refreshOrdersBoxStatus(tx, ordersOf(moved.map((b) => b.code)));
        await refreshTripHanded(tx, String(h.trip_code));
      }
    }
    for (const m of missing) {
      if (h.kind === "driver_agency") continue; // handled per order above (order is blocked)
      const code = m.slice(4);
      const b = (await tx.query<{ agency_id: number; agency_code: string; agency_name: string }>(
        "select b.agency_id, a.code as agency_code, a.name as agency_name from c_boxes b join agencies a on a.id = b.agency_id where b.code = $1",
        [code],
      )).rows[0];
      const contained = (await tx.query<{ order_code: string }>("select order_code from c_box_items where box_code = $1 order by order_code", [code])).rows.map((r) => r.order_code);
      const detail = b
        ? `Thiếu thùng ${code} (Đại lý ${b.agency_code} · ${b.agency_name}, chứa ${contained.length} đơn: ${contained.join(", ") || "—"}) khi bàn giao #${h.id} (${h.kind}).`
        : `Thiếu thùng ${code} khi bàn giao #${h.id} (${h.kind}).`;
      const inc = (await tx.query<{ id: number }>("insert into c_incidents (subject, agency_id, type, note, stage, holder_user_id, reported_by) values ($1,$2,'missing',$3,$4,$5,$6) returning id", [
        // The account holding the box answers for it; a manager may write the slip for boxes the warehouse holds (red team 17/12/2026).
        m, b ? n(b.agency_id) : null, detail, h.kind, (await custodyOf(tx, m))?.userId ?? h.from_user_id, a.id,
      ])).rows[0];
      await notify(tx, { agencyId: b ? n(b.agency_id) : null, kind: "missing", subject: code, message: detail });
      // H1.3 hard block: the box is held, its orders blocked, the trip cannot close until resolved.
      if (b) await holdBox(tx, code, { tripCode: h.trip_code, stage: h.kind, incidentId: n(inc.id), reason: detail });
    }
    return { received: got.length, missing: a.role === "partner" ? missing.length : missing.map((m) => m.split(":")[1]), ...(notLoaded.length ? { notLoaded } : {}) };
  }, (r) => r);
}

export async function cancelHandover(db: Db, actor: Actor, id: number) {
  db = asActor(db, actor);
  const a = staff(actor, ["driver", "staff", "manager", "admin"]);
  return run(db, a, "c.handover.cancelled", `HO:${id}`, async (tx) => {
    const h = await loadHandover(tx, a, id, true);
    if (h.status !== "pending") throw new ServiceError("Bàn giao đã đóng.");
    if (h.from_user_id !== a.id && a.role !== "admin") throw new ServiceError("Chỉ người tạo được hủy.", "forbidden");
    await tx.query("update c_handovers set status = 'cancelled' where id = $1", [h.id]);
    // A load that waited was the only thing keeping the trip open: it may be fully handed now.
    if (h.kind === "agency_trip" && h.trip_code) await refreshTripHanded(tx, h.trip_code);
    return {};
  });
}

// Master bags of these boxes in which every box matches `cond` (extra params start at $2).
async function bagsWhereAll(tx: Queryable, boxes: { bag_code?: unknown }[], cond: string, params: unknown[]): Promise<string[]> {
  const bags = [...new Set(boxes.map((b) => b.bag_code).filter(Boolean).map(String))];
  if (!bags.length) return [];
  return (await tx.query<{ bag_code: string }>(
    `select bag_code from c_boxes where bag_code = any($1::text[]) group by bag_code having bool_and(${cond}) order by bag_code`, [bags, ...params],
  )).rows.map((r) => r.bag_code);
}

// A trip is handed when it has boxes, every one of them reached the partner, and no warehouse-to-truck load is
// still waiting for the driver (those boxes have no trip_code yet, so "every box handed" alone missed them).
async function refreshTripHanded(tx: Queryable, tripCode: string) {
  await tx.query(
    `update c_trips set status = 'handed', handed_at = now()
      where code = $1 and status = 'loading'
        and exists (select 1 from c_boxes where trip_code = $1)
        and not exists (select 1 from c_boxes where trip_code = $1 and status <> 'handed')
        and not exists (select 1 from c_handovers where trip_code = $1 and kind = 'agency_trip' and status = 'pending')`,
    [tripCode],
  );
}

// Parcels the driver currently holds (ready to hand over to the agency).
/** Parcels this driver already listed on a handover that the warehouse has not confirmed yet (parcel → handover id). */
export async function parcelsInPendingHandover(q: Queryable, actor: Actor): Promise<Record<string, number>> {
  q = asActor(q, actor);
  const a = staff(actor, ["driver"]);
  const { rows } = await q.query<{ subject: string; id: number }>(
    "select i.subject, h.id from c_handover_items i join c_handovers h on h.id = i.handover_id where h.status = 'pending' and h.from_user_id = $1 and i.subject like 'parcel:%'",
    [a.id],
  );
  return Object.fromEntries(rows.map((r) => [r.subject.slice(7), n(r.id)]));
}

export async function parcelsHeldBy(q: Queryable, actor: Actor) {
  q = asActor(q, actor);
  const a = staff(actor, ["driver"]);
  const { rows } = await q.query<{ subject: string }>("select subject from c_custody where holder_user_id = $1 and subject like 'parcel:%' order by subject", [a.id]);
  return rows.map((r) => r.subject.slice(7));
}
