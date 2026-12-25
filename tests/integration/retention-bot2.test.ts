// @vitest-environment node
import { existsSync, mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { openDatabase, type Db } from "@/server/db";
import { login } from "@/server/auth";
import type { StaffActor } from "@/server/audit";
import { setClock } from "@/server/clock";
import { cMediaPath } from "@/server/mediaStore";
import { purgeMedia } from "@/server/c/retention";
import { saveConsolidationSettings } from "@/server/c/settings";

// H2.2 / B11: media of delivered orders is purged after the retention period, except when an
// incident is open or was closed less than 180 days ago. Files go, rows stay (marked purged).

const PW = "demo-test-password-123";
const DAY = 86_400_000;
let db: Db;
let owner: StaffActor;
let ql01: StaffActor;
let seq = 0;

async function deliveredOrder(code: string, deliveredDaysAgo: number) {
  const r = (await db.query<{ id: number; route_id: number; created_by: number }>(
    "select a.id, (select id from routes limit 1) as route_id, (select id from staff_users limit 1) as created_by from agencies a order by a.id limit 1",
  )).rows[0];
  await db.query(
    `insert into c_orders (code, origin_agency_id, agency_id, route_id, status, link_token_hash, link_expires_at, pickup_code, sender_phone, sender_phone_norm, created_by, delivered_at)
     values ($1,$2,$2,$3,'delivered',$4, now(), '123456', '0912000111', '0912000111', $5, now() - ($6 || ' days')::interval)`,
    [code, r.id, r.route_id, `hash-${code}`, r.created_by, String(deliveredDaysAgo)],
  );
}

async function media(owner: string) {
  const id = `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;
  await db.query("insert into c_media (id, owner, purpose, kind, file_name, mime, size_bytes) values ($1,$2,'other','photo','p.jpg','image/jpeg',3)", [id, owner]);
  const path = cMediaPath(owner, id, "jpg");
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, "abc");
  return { id, path };
}

async function incident(subject: string, closedDaysAgo: number | null) {
  await db.query(
    `insert into c_incidents (subject, type, note, status, closed_at) values ($1, 'damaged', 'x', $2, case when $3::int is null then null else now() - ($3::int || ' days')::interval end)`,
    [subject, closedDaysAgo === null ? "open" : "closed", closedDaysAgo],
  );
}

beforeEach(async () => {
  process.env.MEDIA_DIR = mkdtempSync(join(tmpdir(), "media-b2-"));
  db = await openDatabase(undefined, { SEED_DEMO_PASSWORD: PW });
  owner = (await login(db, "owner@demo.test", PW)).user;
  ql01 = (await login(db, "ql01@demo.test", PW)).user;
});
afterEach(() => setClock(null));

describe("media retention (B11)", () => {
  test("purges only old delivered media without recent/open incidents; keeps rows and an audit count", async () => {
    await deliveredOrder("RETN-OLD1-A", 100);
    await deliveredOrder("RETN-NEW1-A", 10);
    await deliveredOrder("RETN-OPEN-A", 100);
    await deliveredOrder("RETN-RCNT-A", 100);
    await deliveredOrder("RETN-LONG-A", 400);
    const old = await media("order:RETN-OLD1-A");
    const fresh = await media("order:RETN-NEW1-A");
    const open = await media("order:RETN-OPEN-A");
    const recent = await media("order:RETN-RCNT-A");
    const long = await media("order:RETN-LONG-A");
    await incident("parcel:RETN-OPEN-A-P1", null);
    await incident("order:RETN-RCNT-A", 30);
    await incident("order:RETN-LONG-A", 200);

    await expect(purgeMedia(db, ql01)).rejects.toThrow();
    const r = await purgeMedia(db, owner);
    expect(r.files).toBe(2);
    expect(existsSync(old.path)).toBe(false);
    expect(existsSync(long.path)).toBe(false);
    for (const m of [fresh, open, recent]) expect(existsSync(m.path)).toBe(true);
    const rows = (await db.query<{ id: string; purged_at: unknown }>("select id, purged_at from c_media order by id")).rows;
    expect(rows).toHaveLength(5);
    expect(rows.filter((x) => x.purged_at).map((x) => x.id).sort()).toEqual([old.id, long.id].sort());
    const a = (await db.query<{ detail: { files: number } }>("select detail from audit_log where action = 'c.media.purged' and outcome = 'success'")).rows;
    expect(a).toHaveLength(1);
    expect(a[0].detail.files).toBe(2);

    // Running again changes nothing; a fake clock 100 days later makes the 10-day-old order due.
    expect((await purgeMedia(db, owner)).files).toBe(0);
    setClock(() => new Date(Date.now() + 100 * DAY));
    expect((await purgeMedia(db, { type: "system" })).files).toBe(1);
    expect(existsSync(fresh.path)).toBe(false);
  });

  test("retention days is a setting on the settings screen", async () => {
    await deliveredOrder("RETN-SET1-A", 100);
    const m = await media("order:RETN-SET1-A");
    await saveConsolidationSettings(db, owner, { c_media_retention_days: "120" });
    expect((await purgeMedia(db, owner)).files).toBe(0);
    expect(existsSync(m.path)).toBe(true);
  });

  // Audit 21/11/2026: an incident on the master bag (torn, missing) is a dispute about every box and order inside
  // it. Before, only the bag's own photos were kept and the order and box evidence inside it was deleted.
  test("an open or recent incident on the master bag keeps the order and box evidence inside it", async () => {
    const r = (await db.query<{ id: number; route_id: number; created_by: number }>(
      "select a.id, (select id from routes limit 1) as route_id, (select id from staff_users limit 1) as created_by from agencies a order by a.id limit 1",
    )).rows[0];
    const bagBox = async (bag: string, box: string, order: string) => {
      await deliveredOrder(order, 200);
      await db.query("insert into c_master_bags (code, ext_code, agency_id, route_id, status, created_by) values ($1,$2,$3,$4,'handed',$5)", [bag, `EXT${bag}`, r.id, r.route_id, r.created_by]);
      await db.query("insert into c_boxes (code, ext_code, agency_id, route_id, status, created_by, bag_code) values ($1,$2,$3,$4,'handed',$5,$6)", [box, `EXT${box}`, r.id, r.route_id, r.created_by, bag]);
      await db.query("insert into c_box_items (box_code, order_code, parcels) values ($1,$2,1)", [box, order]);
      return { order: await media(`order:${order}`), box: await media(`box:${box}`), bag: await media(`bag:${bag}`) };
    };
    const open = await bagBox("BG-01-RTB1", "01-RTB1BOX", "RETN-BAG1-A");
    const recent = await bagBox("BG-01-RTB2", "01-RTB2BOX", "RETN-BAG2-A");
    const old = await bagBox("BG-01-RTB3", "01-RTB3BOX", "RETN-BAG3-A");
    await incident("bag:BG-01-RTB1", null);
    await incident("bag:BG-01-RTB2", 30);
    await incident("bag:BG-01-RTB3", 200);

    expect((await purgeMedia(db, owner)).files).toBe(3);
    for (const m of [open, recent]) for (const f of Object.values(m)) expect(existsSync(f.path)).toBe(true);
    for (const f of Object.values(old)) expect(existsSync(f.path)).toBe(false);
  });

  // Audit 21/11/2026: cancelled and refused orders kept their photos (and the customer's declaration photos)
  // forever; a refusal's evidence stays while its incident is open.
  test("cancelled and refused orders age out like delivered ones; a refusal under dispute is kept", async () => {
    const r = (await db.query<{ id: number; route_id: number; created_by: number }>(
      "select a.id, (select id from routes limit 1) as route_id, (select id from staff_users limit 1) as created_by from agencies a order by a.id limit 1",
    )).rows[0];
    const order = async (code: string, status: string, daysAgo: number) => {
      await db.query(
        `insert into c_orders (code, origin_agency_id, agency_id, route_id, status, link_token_hash, link_expires_at, pickup_code, sender_phone, sender_phone_norm, created_by, updated_at, cancelled_at)
         values ($1,$2,$2,$3,$4,$5, now(), '123456', '0912000111', '0912000111', $6, now() - ($7 || ' days')::interval, case when $4 = 'cancelled' then now() - ($7 || ' days')::interval end)`,
        [code, r.id, r.route_id, status, `hash-${code}`, r.created_by, String(daysAgo)],
      );
      return media(`order:${code}`);
    };
    const oldCancel = await order("RETN-CAN1-A", "cancelled", 120);
    const newCancel = await order("RETN-CAN2-A", "cancelled", 10);
    const oldRefuse = await order("RETN-REF1-A", "refused", 120);
    const disputed = await order("RETN-REF2-A", "refused", 120);
    await incident("order:RETN-REF2-A", null);
    expect((await purgeMedia(db, owner)).files).toBe(2);
    expect([oldCancel, newCancel, oldRefuse, disputed].map((m) => existsSync(m.path))).toEqual([false, true, false, true]);
  });
});

