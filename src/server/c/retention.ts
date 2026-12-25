import { requireRole, type Actor } from "../audit";
import { now } from "../clock";
import { getSettings, num, type Db, type Queryable, asActor } from "../db";
import { mediaType, removeCMedia } from "../mediaStore";
import { run } from "./core";

// Media retention (plan H2.2 / B11). Photos/videos of delivered orders are deleted from disk once the
// retention period (setting c_media_retention_days) has passed since delivery. The c_media row is kept
// and marked purged_at; one audit row records the counts. Ledgers and the audit log are never touched.
// Never purged: an order (or a box holding it) with an open incident, or one closed < 180 days ago
// (evidence for a dispute, plan 06 section 6).

export const INCIDENT_HOLD_DAYS = 180;

// Incidents about an order: subject 'order:X', 'parcel:X-Pn', 'box:B' of a box that held it, or 'bag:G' of the
// master bag that box travelled in (a damaged or missing bag is a dispute about every order inside it).
const ORDER_HAS_HOLD = `exists (
  select 1 from c_incidents i
   where (i.subject = 'order:' || o.code or i.subject like 'parcel:' || o.code || '-P%'
          or i.subject in (select 'box:' || bi.box_code from c_box_items bi where bi.order_code = o.code)
          or i.subject in (select 'bag:' || b.bag_code from c_box_items bi join c_boxes b on b.code = bi.box_code
                            where bi.order_code = o.code and b.bag_code is not null))
     and (i.status = 'open' or i.closed_at is null or i.closed_at > $2::timestamptz - interval '${INCIDENT_HOLD_DAYS} days'))`;

// Orders whose evidence must stay: an incident on them (or their parcels, box, bag) is open or closed less than
// INCIDENT_HOLD_DAYS ago.
export async function ordersOnHold(q: Queryable, codes: string[], at: Date): Promise<Set<string>> {
  if (!codes.length) return new Set();
  const rows = (await q.query<{ code: string }>(`select o.code from c_orders o where o.code = any($1::text[]) and ${ORDER_HAS_HOLD}`, [codes, at.toISOString()])).rows;
  return new Set(rows.map((r) => r.code));
}

export async function purgeMedia(db: Db, actor: Actor) {
  db = asActor(db, actor);
  if (actor.type !== "system") requireRole(actor, ["admin"]);
  const at = now();
  const result = await run(db, actor, "c.media.purged", null, async (tx) => {
    const days = num(await getSettings(tx), "c_media_retention_days");
    const cutoff = new Date(at.getTime() - days * 86_400_000).toISOString();
    const nowIso = at.toISOString();
    // Orders that are due: finished before the cutoff and with no incident hold.
    // An international order ends with us when handed to Ellie (plan 11): its clock starts then.
    // Cancelled and refused orders end too (audit 21/11/2026: their photos and the customer's declaration photos
    // were kept forever). A refusal opens an incident, so its evidence stays while that incident is open and
    // INCIDENT_HOLD_DAYS after it closes.
    const due = `select o.code from c_orders o where ((o.status = 'delivered' and o.delivered_at < $1::timestamptz)
      or (o.ellie_handed_at is not null and o.ellie_handed_at < $1::timestamptz)
      or (o.status = 'cancelled' and coalesce(o.cancelled_at, o.updated_at) < $1::timestamptz)
      or (o.status = 'refused' and o.updated_at < $1::timestamptz)) and not ${ORDER_HAS_HOLD}`;
    // A box is due only when every order in it is due and the box itself has no hold.
    const rows = (await tx.query<{ id: string; owner: string; mime: string; size_bytes: number | string }>(
      `with due as (${due})
       select m.id, m.owner, m.mime, m.size_bytes from c_media m
        where m.purged_at is null and (
          m.owner in (select 'order:' || code from due)
          or m.owner in (
            select 'box:' || b.code from c_boxes b
             where exists (select 1 from c_box_items bi where bi.box_code = b.code)
               and not exists (select 1 from c_box_items bi where bi.box_code = b.code and bi.order_code not in (select code from due))
               and not exists (select 1 from c_incidents i where (i.subject = 'box:' || b.code or i.subject = 'bag:' || b.bag_code)
                  and (i.status = 'open' or i.closed_at is null or i.closed_at > $2::timestamptz - interval '${INCIDENT_HOLD_DAYS} days')))
          or m.owner in (
            select 'bag:' || g.code from c_master_bags g
             where exists (select 1 from c_boxes b where b.bag_code = g.code)
               and not exists (select 1 from c_boxes b join c_box_items bi on bi.box_code = b.code where b.bag_code = g.code and bi.order_code not in (select code from due))
               and not exists (select 1 from c_incidents i where i.subject = 'bag:' || g.code
                  and (i.status = 'open' or i.closed_at is null or i.closed_at > $2::timestamptz - interval '${INCIDENT_HOLD_DAYS} days'))))
        order by m.id`,
      [cutoff, nowIso],
    )).rows;
    let bytes = 0;
    for (const m of rows) {
      bytes += Number(m.size_bytes);
      await tx.query("update c_media set purged_at = $2 where id = $1", [m.id, nowIso]);
    }
    return { rows, summary: { files: rows.length, bytes, retentionDays: days, owners: new Set(rows.map((r) => r.owner)).size } };
  }, (r) => r.summary);
  // Files are deleted only after the rows are marked (commit first, so a failed run deletes nothing).
  for (const m of result.rows) {
    const t = mediaType(m.mime);
    if (t) await removeCMedia(m.owner, m.id, t.ext);
  }
  return result.summary;
}

// Housekeeping of short-lived rows (load simulation 20/11/2026): these tables only ever grew, because
// nothing removed rows once they stopped mattering. Runs with the nightly photo clean-up.
// Never touched: orders, ledgers, the audit log, the chain of hands (evidence, kept by design).
//  - staff and customer sessions that expired more than a day ago (sign-out and lock already remove live ones)
//  - press / scan ids older than 30 days (a retried press or a phone's offline queue is never that late)
//  - guess counters with no lock that have not moved for a day
//  - notifications already read and older than 90 days; SLA reminders older than 30 days, read or not (a newer
//    reminder replaces them, and nobody reads month-old ones)
export const HOUSEKEEPING = { sessionsDays: 1, clientOpsDays: 30, attemptsDays: 1, readNotificationsDays: 90, slaNotificationsDays: 30 } as const;
export async function housekeeping(db: Db, actor: Actor) {
  db = asActor(db, actor);
  if (actor.type !== "system") requireRole(actor, ["admin"]);
  return run(db, actor, "c.housekeeping", null, async (tx) => {
    const del = async (sql: string) => (await tx.query(`${sql} returning 1`)).rows.length;
    return {
      sessions: await del(`delete from sessions where expires_at < now() - interval '${HOUSEKEEPING.sessionsDays} day'`),
      customerSessions: await del(`delete from c_customer_sessions where expires_at < now() - interval '${HOUSEKEEPING.sessionsDays} day'`),
      clientOps: await del(`delete from c_client_ops where at < now() - interval '${HOUSEKEEPING.clientOpsDays} days'`),
      attempts: await del(`delete from c_attempts where (locked_until is null or locked_until < now()) and updated_at < now() - interval '${HOUSEKEEPING.attemptsDays} day'`),
      lookupAttempts: await del(`delete from lookup_attempts where (locked_until is null or locked_until < now()) and window_started_at < now() - interval '${HOUSEKEEPING.attemptsDays} day'`),
      notifications: await del(`delete from c_notifications where (read_at is not null and created_at < now() - interval '${HOUSEKEEPING.readNotificationsDays} days')
        or (kind = 'sla' and created_at < now() - interval '${HOUSEKEEPING.slaNotificationsDays} days')`),
    };
  }, (r) => r);
}

// The embedded database (PGlite, used on the VPS) runs as one process with no background workers, so
// Postgres' automatic clean-up never runs (autovacuum is "on" but has no worker to do it). Every update leaves
// the old copy of the row on disk; without this the data folder grows even when the data does not.
// The same goes for the checkpoint: with no checkpointer the write-ahead log (pg_wal) is never recycled and
// grows in a straight line forever (measured: +32 MB every 3 nights on a small table); with a nightly
// checkpoint it stays flat (32 MB). Measured 20/11/2026. Hosted Postgres (DATABASE_URL) does both by itself.
export async function compactEmbedded(db: Db): Promise<boolean> {
  if (!db.pglite) return false;
  // Maintenance on the embedded engine itself (owner, outside any transaction): VACUUM cannot run in one.
  await db.pglite.query("vacuum (analyze)");
  await db.pglite.query("checkpoint");
  return true;
}
