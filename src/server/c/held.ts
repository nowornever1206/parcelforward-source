import { ServiceError } from "../audit";
import type { Queryable } from "../db";
import { n, notify, notifyMany, notifyOrderPeople, refreshOrderBoxStatus, setOrderStatus } from "./core";

// Hard block for a box that must not travel further (plan H1.3). A box that does not arrive at the trip
// load or at the transit handover, or that arrives with the wrong seal number (security review
// 20/11/2026), is "held": every order in it is blocked and the trip it belongs to cannot be closed until
// the system owner confirms the box (releaseHeldBox) or its incident is resolved.

export async function holdBox(tx: Queryable, boxCode: string, input: { tripCode: string | null; stage: string; incidentId: number; reason?: string }) {
  const b = (await tx.query<{ status: string; agency_id: number; bag_code: string | null }>("select status, agency_id, bag_code from c_boxes where code = $1 for update", [boxCode])).rows[0];
  if (!b || b.status === "held") return;
  const reason = input.reason ?? `Thiếu thùng ${boxCode} khi bàn giao (${input.stage}).`;
  // EGM #4 deadlock fix: if this box was missing during partial bag loading while sibling boxes already moved on,
  // detach the missing box from the master bag so sibling boxes can finish their trip and this box returns cleanly
  // as a standalone sealed box once released!
  let detachBag = false;
  if (b.bag_code && b.status === "sealed") {
    const movedSibling = await tx.query(
      "select 1 from c_boxes where bag_code = $1 and code <> $2 and status in ('in_trip', 'handed') limit 1",
      [b.bag_code, boxCode],
    );
    if (movedSibling.rows.length > 0) detachBag = true;
  }
  await tx.query(
    `update c_boxes set status = 'held', held_prev_status = $2, held_trip_code = $3, held_reason = $4, held_at = now(), held_incident_id = $5${detachBag ? ", bag_code = null" : ""} where code = $1`,
    [boxCode, b.status, input.tripCode, reason, input.incidentId],
  );
  if (b.bag_code) {
    if (detachBag) {
      // Remaining sibling boxes in the bag may now all be on the same trip — update bag state cleanly.
      const siblings = (await tx.query<{ status: string; trip_code: string | null }>(
        "select status, trip_code from c_boxes where bag_code = $1",
        [b.bag_code],
      )).rows;
      if (siblings.length > 0 && siblings.every((s) => s.status === "in_trip" && s.trip_code && s.trip_code === siblings[0].trip_code)) {
        await tx.query("update c_master_bags set status = 'in_trip', trip_code = $2 where code = $1 and status = 'sealed'", [b.bag_code, siblings[0].trip_code]);
      }
    } else {
      await tx.query("update c_master_bags set status = 'held' where code = $1", [b.bag_code]);
    }
  }
  for (const o of (await tx.query<{ code: string; status: string }>(
    "select o.code, o.status from c_box_items i join c_orders o on o.code = i.order_code where i.box_code = $1 for update of o", [boxCode],
  )).rows) {
    // A cancelled/finished order can still sit in a sealed box physically: never bring it back to life.
    if (["blocked", "cancelled", "delivered", "refused"].includes(o.status)) continue;
    await setOrderStatus(tx, o.code, "blocked", "blocked_next = $3, block_reason = $4", [o.status, reason]);
  }
  const msg = `${reason} Đơn trong thùng bị chặn; chuyến không đóng được tới khi chủ hệ thống xác nhận hoặc sự cố được giải quyết.`;
  await notify(tx, { agencyId: n(b.agency_id), kind: "box_held", subject: boxCode, message: msg });
  await notify(tx, { agencyId: null, kind: "box_held", subject: boxCode, message: msg, skipExternal: true });
}

export async function releaseBox(tx: Queryable, boxCode: string, resolution: string, actorId: number) {
  const b = (await tx.query<{ status: string; held_prev_status: string | null; bag_code: string | null; held_incident_id: number | null; arrival_seal_no: string | null }>(
    "select status, held_prev_status, bag_code, held_incident_id, arrival_seal_no from c_boxes where code = $1 for update", [boxCode],
  )).rows[0];
  if (!b || b.status !== "held") throw new ServiceError("Thùng không bị giữ.");
  const unblocked: string[] = [];
  // Audit 21/11/2026: a box held for a wrong seal goes back to the driver (in_trip) to be handed over again. The
  // seal now on it is the one the partner saw on arrival; keeping the departure number made every honest
  // re-handover hold the box again. The owner has checked the goods, so that seal becomes the expected one
  // (the departure number stays in the incident note and the audit log).
  if (b.held_incident_id !== null && b.arrival_seal_no) {
    const inc = (await tx.query<{ type: string }>("select type from c_incidents where id = $1", [b.held_incident_id])).rows[0];
    if (inc?.type === "seal_mismatch") {
      await tx.query("update c_boxes set seal_no = arrival_seal_no where code = $1", [boxCode]);
    }
  }
  await tx.query(
    "update c_boxes set status = $2, held_prev_status = null, held_trip_code = null, held_reason = null, held_at = null, held_incident_id = null where code = $1",
    [boxCode, b.held_prev_status ?? "sealed"],
  );
  if (b.bag_code) {
    const members = (await tx.query<{ status: string; trip_code: string | null }>(
      "select status, trip_code from c_boxes where bag_code = $1",
      [b.bag_code],
    )).rows;
    if (!members.some((m) => m.status === "held")) {
      const nextBagStatus =
        members.length > 0 && members.every((m) => m.status === "handed")
          ? "handed"
          : members.length > 0 && members.every((m) => m.status === "in_trip" || m.status === "handed")
            ? "in_trip"
            : "sealed";
      await tx.query(
        "update c_master_bags set status = $2 where code = $1 and status = 'held'",
        [b.bag_code, nextBagStatus],
      );
    }
  }
  for (const o of (await tx.query<{ code: string; status: string; blocked_next: string | null }>(
    "select o.code, o.status, o.blocked_next from c_box_items i join c_orders o on o.code = i.order_code where i.box_code = $1", [boxCode],
  )).rows) {
    if (o.status !== "blocked" || (await orderHasHeldBox(tx, o.code))) continue;
    await setOrderStatus(tx, o.code, o.blocked_next ?? "boxed", "blocked_next = null, block_reason = null, resolution = $3, resolved_by = $4, resolved_at = now()", [resolution, actorId]);
    await refreshOrderBoxStatus(tx, o.code);
    unblocked.push(o.code);
  }
  // Unit 06: the staff who packed/sealed the box and the people of each unblocked order are told.
  const packers = (await tx.query<{ id: number }>(
    `select distinct u.id from c_boxes b join staff_users u on u.id in (b.created_by, b.sealed_by)
      where b.code = $1 and u.active and u.role in ('staff','manager') and u.agency_id = b.agency_id and u.id <> $2`, [boxCode, actorId],
  )).rows;
  await notifyMany(tx, packers.map((u) => ({ userId: n(u.id), kind: "box_released", subject: boxCode, message: `Thùng ${boxCode} hết bị giữ: ${resolution}.`, skipExternal: true })));
  await notifyOrderPeople(tx, unblocked, [actorId], "released", (c) => `Đơn ${c} hết bị chặn: ${resolution}. Làm tiếp bước sau.`);
}

export async function orderHasHeldBox(q: Queryable, orderCode: string): Promise<boolean> {
  return (await q.query("select 1 from c_box_items i join c_boxes b on b.code = i.box_code where i.order_code = $1 and b.status = 'held'", [orderCode])).rows.length > 0;
}

export async function tripHasHeldBox(q: Queryable, tripCode: string): Promise<boolean> {
  return (await q.query("select 1 from c_boxes where status = 'held' and (held_trip_code = $1 or trip_code = $1)", [tripCode])).rows.length > 0;
}
