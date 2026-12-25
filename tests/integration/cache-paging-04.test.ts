// @vitest-environment node
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, test } from "vitest";
import { getSettings, openDatabase, type Db } from "@/server/db";
import { audit, type StaffActor } from "@/server/audit";
import { login, userForToken } from "@/server/auth";
import { cacheKeys } from "@/server/cache";
import * as co from "@/server/c/orders";
import * as ho from "@/server/c/handover";
import * as md from "@/server/c/media";
import * as dash from "@/server/c/dashboard";
import * as rt from "@/server/c/routes";
import * as st from "@/server/c/settings";
import * as pl from "@/server/pricing/lists";
import { dashboardData, orderPageData } from "@/server/c/pages";
import { HIDDEN_SHORT } from "@/server/c/pii";
import { countQueries } from "./query-count";

// Unit 04: shared config cached by a version every write bumps; order list paging; query budgets (test-plan T2).
// Budgets count sequential round trips INCLUDING the session lookup every page and action makes first.

const PW = "demo-test-password-123";
const PRICES = "fixtures/pricing/ellie-bang-gia-dai-ly-2026-11-13.xlsx";
let db: Db;
const u: Record<string, StaffActor> = {};
const tok: Record<string, string> = {};
let intlRoute: number;

const declareInput = (extra: Partial<co.DeclareInput> = {}): co.DeclareInput => ({
  senderName: "Nguyễn Văn Gửi", senderAddress: "12 Phố Huế, Hà Nội", receiverName: "Jane Doe", receiverPhone: "+61 400 000 000",
  receiverProvince: "VIC", receiverAddress: "1 Collins St", deliveryMode: "door", payer: "sender", codVnd: 0, parcels: 2, weightKg: 6,
  items: [{ name: "Quần áo", qty: 3 }], noProhibited: true, policyAccepted: true,
  receiverCity: "Melbourne", receiverPostcode: "3000", destCountry: "AU", declaredValueUsd: 50, ...extra,
});

async function declaredIntl(parcels = 2) {
  const { code, token } = await co.createDraft(db, u.ql01, { senderPhone: "0912000111", routeId: intlRoute });
  await co.declare(db, token, declareInput({ parcels }));
  await md.recordMedia(db, { type: "customer", orderCode: code, method: "link" }, { id: randomUUID(), owner: `order:${code}`, purpose: "declare", kind: "photo", fileName: "g.jpg", mime: "image/jpeg", sizeBytes: 2000 });
  return { code, token };
}

const version = async () => (await db.query<{ v: string }>("select id::text || ':' || v as v from config_version")).rows[0].v;

beforeAll(async () => {
  db = await openDatabase(undefined, { SEED_DEMO_PASSWORD: PW });
  for (const e of ["owner", "ql01", "kho01", "tx01"]) {
    const r = await login(db, `${e}@demo.test`, PW);
    u[e] = r.user;
    tok[e] = r.token;
  }
  intlRoute = (await dash.listRoutes(db)).find((r) => r.international)!.id;
  await pl.activatePriceList(db, u.owner, (await pl.importEllie(db, u.owner, readFileSync(PRICES), "Bảng giá.xlsx", "13.11.2026")).id);
}, 300_000);

describe("order page errors", () => {
  test("a database fault is thrown, not shown as 'order not found'; a refusal still is", async () => {
    const { code } = await declaredIntl();
    const failing = (pattern: RegExp): Db => {
      const wrap = <Q extends { query: Db["query"] }>(q: Q): Q => ({ ...q, query: ((sql: string, params?: unknown[]) => (pattern.test(sql) ? Promise.reject(new Error("timeout")) : q.query(sql, params))) as Db["query"] });
      return { ...wrap(db), transaction: (fn) => db.transaction((tx) => fn(wrap(tx))) };
    };
    await expect(orderPageData(failing(/from c_custody_moves/), u.ql01, code)).rejects.toThrow("timeout");
    await expect(orderPageData(db, (await login(db, "ql02@demo.test", PW)).user, code)).resolves.toBeNull(); // other agency: refused, shown as missing
  });
});

describe("query budgets (T2)", () => {
  test("dashboard ≤ 4 sequential round trips; order page ≤ 6; scan ≤ 8; media view 3 statements", async () => {
    const { code } = await declaredIntl();
    const c = countQueries(db);
    const page = async (who: string, fn: (user: StaffActor) => Promise<unknown>) => {
      await fn(u[who]); // the shared cache is warm, as after any earlier request
      c.reset();
      const user = (await userForToken(c.db, tok[who]))!;
      await fn(user);
      return { n: c.count(), rounds: c.rounds() };
    };
    const dashOwner = await page("owner", (user) => dashboardData(c.db, user));
    const dashManager = await page("ql01", (user) => dashboardData(c.db, user));
    const order = await page("ql01", async (user) => {
      const d = await orderPageData(c.db, user, code);
      expect(d!.ellie!.cost).toMatchObject({ table: "au_air", column: "metro_1" }); // the quote card really priced it
    });
    const orderOwner = await page("owner", (user) => orderPageData(c.db, user, code));
    const scan = await page("kho01", (user) => dash.resolveScan(c.db, user, code).catch(() => null));
    const m = (await db.query<{ id: string }>("select id from c_media where owner = $1", [`order:${code}`])).rows[0];
    const media = await page("ql01", async (user) => {
      const f = await md.mediaForViewer(c.db, user, m.id);
      await audit(c.db, user, "c.media.viewed", code, "success", { media: f.id });
    });
    console.log(`[unit04] dashboard owner=${JSON.stringify(dashOwner)} manager=${JSON.stringify(dashManager)} order=${JSON.stringify(order)} orderOwner=${JSON.stringify(orderOwner)} scan=${JSON.stringify(scan)} media=${JSON.stringify(media)}`);
    expect(dashOwner.rounds).toBeLessThanOrEqual(4);
    expect(dashManager.rounds).toBeLessThanOrEqual(4);
    expect(order.rounds).toBeLessThanOrEqual(6);
    expect(orderOwner.rounds).toBeLessThanOrEqual(6);
    expect(scan.rounds).toBeLessThanOrEqual(8);
    expect(media.n).toBeLessThanOrEqual(3);
  }, 120_000);

  test("a handover scan stays ≤ 8 with the session", async () => {
    const { code, token } = await declaredIntl(1);
    await co.quoteOrder(db, u.ql01, code, { feeVnd: 120000 });
    await co.confirmQuote(db, token, { termsAccepted: true, feeVnd: 120000 });
    const view = (await co.customerView(db, token))!;
    await ho.pickup(db, u.tx01, code, view.pickupPayload!.split(":")[2], view.parcels);
    const { id } = await ho.createHandover(db, u.tx01, { kind: "driver_agency", subjects: view.parcels.map((p) => `parcel:${p}`) });
    const c = countQueries(db);
    const user = (await userForToken(c.db, tok.kho01))!;
    await ho.receiveItem(c.db, user, id, view.parcels[0]);
    console.log(`[unit04] receive scan=${c.count()} rounds=${c.rounds()}`);
    expect(c.rounds()).toBeLessThanOrEqual(8);
  }, 60_000);

  test("media view: other agency and blind-count rules still refuse", async () => {
    const { code } = await declaredIntl();
    const m = (await db.query<{ id: string }>("select id from c_media where owner = $1", [`order:${code}`])).rows[0];
    const ql02 = (await login(db, "ql02@demo.test", PW)).user;
    await expect(md.mediaForViewer(db, ql02, m.id)).rejects.toThrow();
    await expect(md.mediaForViewer(db, u.tx01, m.id)).rejects.toThrow();
    expect((await md.mediaForViewer(db, u.owner, m.id)).owner).toBe(`order:${code}`);
  });
});

describe("shared config cache", () => {
  test("every write is seen at once, also a write made outside this process's code", async () => {
    const before = await version();
    expect((await getSettings(db)).c_link_days).toBe(7);
    await st.saveConsolidationSettings(db, u.owner, { c_link_days: "9" });
    expect(await version()).not.toBe(before);
    expect((await getSettings(db)).c_link_days).toBe(9);
    // Another server process (or a script) writes straight to the table: the trigger still bumps the version.
    await db.query("update settings set value = '11'::jsonb where key = 'c_link_days'");
    expect((await getSettings(db)).c_link_days).toBe(11);

    const r = (await dash.listRoutes(db))[0];
    await rt.updateRoute(db, u.owner, r.id, { name: "Tuyến mới tên", ratePerKgVnd: r.ratePerKgVnd, divisor: r.divisor });
    expect((await dash.listRoutes(db)).find((x) => x.id === r.id)!.name).toBe("Tuyến mới tên");
    await rt.setRouteActive(db, u.owner, r.id, false);
    expect((await dash.listRoutes(db)).some((x) => x.id === r.id)).toBe(false);
    expect((await dash.allRoutes(db)).some((x) => x.id === r.id)).toBe(true);
    await rt.setRouteActive(db, u.owner, r.id, true);

    await dash.createAgency(db, u.owner, { code: "77", name: "Đại lý thử" });
    expect((await dash.listAgencies(db)).map((a) => a.code)).toContain("77");
    await db.query("update agencies set active = false where code = '77'");
    expect((await dash.listAgencies(db)).find((a) => a.code === "77")!.active).toBe(false);
  });

  test("a rolled-back write is never served; the box counter does not clear the cache", async () => {
    const keep = (await getSettings(db)).c_code_lock_minutes;
    await expect(db.transaction(async (tx) => {
      await tx.query("update settings set value = '99'::jsonb where key = 'c_code_lock_minutes'");
      expect((await getSettings(tx)).c_code_lock_minutes).toBe(99); // the writer sees its own change
      throw new Error("rollback");
    })).rejects.toThrow("rollback");
    expect((await getSettings(db)).c_code_lock_minutes).toBe(keep);
    const v = await version();
    await db.query("update agencies set box_seq = box_seq + 1");
    expect(await version()).toBe(v);
  });

  test("cached values are shared and read-only; nothing per user is kept", async () => {
    const routes = await dash.listRoutes(db);
    expect(() => { (routes[0] as { name: string }).name = "x"; }).toThrow();
    const s = await getSettings(db);
    s.c_link_days = 1; // getSettings hands out a copy
    expect((await getSettings(db)).c_link_days).not.toBe(1);
    for (const k of cacheKeys()) expect(k).toMatch(/^(settings|routes|agencies|price:[\w:]+)$/);
  });

  test("a price list switched off or on is seen at once", async () => {
    const id = (await pl.activeListId(db))!;
    expect(id).toBeGreaterThan(0);
    await db.query("update price_lists set status = 'retired'");
    expect(await pl.activeListId(db)).toBeNull();
    await pl.activatePriceList(db, u.owner, id);
    expect(await pl.activeListId(db)).toBe(id);
  });
});

describe("order list paging", () => {
  test("50 per page, no overlap; owner sees names, manager masked", async () => {
    const fresh = await openDatabase(undefined, { SEED_DEMO_PASSWORD: PW });
    const owner = (await login(fresh, "owner@demo.test", PW)).user;
    const ql = (await login(fresh, "ql01@demo.test", PW)).user;
    const route = (await dash.listRoutes(fresh))[0].id;
    for (let i = 0; i < 53; i++) {
      const { token } = await co.createDraft(fresh, ql, { senderPhone: `0912000${100 + i}`, routeId: route });
      if (i === 0) {
        await co.declare(fresh, token, {
          ...declareInput(), senderName: "Bí Mật Gửi", receiverName: "Bí Mật Nhận", receiverPhone: "0909123456", receiverProvince: "Huế",
          payer: "receiver", destCountry: undefined, receiverCity: undefined, receiverPostcode: undefined, declaredValueUsd: undefined,
        });
      }
    }
    const p1 = await co.listOrdersPage(fresh, owner, {});
    const p2 = await co.listOrdersPage(fresh, owner, { page: 2 });
    expect(p1.rows).toHaveLength(50);
    expect(p1.hasMore).toBe(true);
    expect(p2.rows).toHaveLength(3);
    expect(p2.hasMore).toBe(false);
    expect(new Set([...p1.rows, ...p2.rows].map((r) => r.code)).size).toBe(53);
    expect((await co.listOrdersPage(fresh, owner, { page: -4 })).page).toBe(1);
    expect([...p1.rows, ...p2.rows].some((r) => r.senderName === "Bí Mật Gửi")).toBe(true);
    const asManager = [...(await co.listOrdersPage(fresh, ql, {})).rows, ...(await co.listOrdersPage(fresh, ql, { page: 2 })).rows];
    expect(asManager).toHaveLength(53);
    expect(JSON.stringify(asManager)).not.toContain("Bí Mật");
    expect(asManager.every((r) => r.senderPhone === HIDDEN_SHORT && r.senderName === "" && r.receiverName === "")).toBe(true);
    await fresh.close();
  }, 180_000);
});

test("indexes for notifications, boxes and trips filters exist", async () => {
  const names = (await db.query<{ indexname: string }>("select indexname from pg_indexes where tablename in ('c_notifications', 'c_boxes', 'c_trips')")).rows.map((r) => r.indexname);
  for (const n of ["c_notifications_user_id_idx", "c_notifications_agency_id_idx", "c_boxes_agency_status_created_idx", "c_trips_driver_status_idx", "c_trips_status_created_idx"]) expect(names).toContain(n);
});
