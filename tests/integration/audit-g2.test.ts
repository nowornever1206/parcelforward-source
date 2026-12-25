// @vitest-environment node
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import { databaseReady, openDatabase, type Db } from "@/server/db";
import { login } from "@/server/auth";
import type { StaffActor } from "@/server/audit";
import { backupDatabase } from "@/server/backup";
import * as co from "@/server/c/orders";
import * as md from "@/server/c/media";
import * as ho from "@/server/c/handover";
import * as bx from "@/server/c/boxes";
import * as tr from "@/server/c/trips";
import * as pa from "@/server/c/partner";
import * as lg from "@/server/c/ledger";
import * as lim from "@/server/c/limits";
import * as ts from "@/server/c/twostep";
import * as dash from "@/server/c/dashboard";
import { inspected } from "./flow-helpers";
import { stepOf, totpAt } from "@/server/totp";

// Audit 21/11/2026, group 2: smaller defects found by the 10-agent review. One test per defect.

const PW = "demo-test-password-123";
let db: Db;
const u: Record<string, StaffActor> = {};
let routeId: number;

const input = (over: Partial<co.DeclareInput> = {}): co.DeclareInput => ({
  senderName: "Nguyễn Văn Gửi", senderAddress: "12 Phố Huế, Hà Nội",
  receiverName: "Trần Thị Nhận", receiverPhone: "0909123456", receiverProvince: "TP. Hồ Chí Minh", receiverAddress: "34 Lê Lợi, Quận 1",
  deliveryMode: "door", payer: "sender", codVnd: 0, parcels: 2, weightKg: 6, items: [{ name: "Áo", qty: 2 }],
  noProhibited: true, policyAccepted: true, ...over,
});

beforeEach(async () => {
  db = await openDatabase(undefined, { SEED_DEMO_PASSWORD: PW });
  for (const e of ["owner", "ql01", "kho01", "tx01", "xegom", "doitac"]) u[e] = (await login(db, `${e}@demo.test`, PW)).user;
  routeId = (await dash.listRoutes(db))[0].id;
});

async function quoted(over: Partial<co.DeclareInput> = {}) {
  const { code, token } = await co.createDraft(db, u.ql01, { senderPhone: "0912000111", routeId });
  await co.declare(db, token, input(over));
  await md.recordMedia(db, { type: "customer", orderCode: code, method: "link" }, { id: randomUUID(), owner: `order:${code}`, purpose: "declare", kind: "photo", fileName: "p.jpg", mime: "image/jpeg", sizeBytes: 2000 });
  await co.quoteOrder(db, u.ql01, code, { feeVnd: 120000 });
  await co.confirmQuote(db, token, { termsAccepted: true, feeVnd: 120000 });
  return { code, token };
}
const row = async (code: string) => (await db.query<Record<string, unknown>>("select * from c_orders where code = $1", [code])).rows[0];

describe("quote and declaration", () => {
  test("re-saving an unchanged form with a 3-decimal weight keeps the accepted quote", async () => {
    const { code, token } = await quoted({ weightKg: 0.125 });
    await co.declare(db, token, input({ weightKg: 0.125 }));
    expect((await row(code)).quote_confirmed_at).not.toBeNull();
  });

  test("a change that voids the quote also drops the agreed fee", async () => {
    const { code, token } = await quoted();
    expect(Number((await row(code)).fee_vnd)).toBe(120000);
    await co.declare(db, token, input({ receiverAddress: "56 Lê Lợi, Quận 1" }));
    const o = await row(code);
    expect(o.quoted_at).toBeNull();
    expect(o.fee_vnd).toBeNull();
  });

  test("the estimate bills by the half kilo, in whole đồng", () => {
    expect(co.computeEstimateVnd(2.1, 30000, 0, null)).toBe(75000); // 2.5 kg
    expect(co.computeEstimateVnd(0.1 + 0.2, 33333, 0, null)).toBe(16667); // 0.5 kg, no float noise
    expect(co.computeEstimateVnd(1, 30000, 50000, null)).toBe(50000); // minimum fee
  });
});

describe("parcels counted fewer at the check", () => {
  test("the extra parcel labels go, with their holder", async () => {
    const { code, token } = await quoted({ parcels: 2 });
    const v = (await co.customerView(db, token))!;
    await ho.pickup(db, u.tx01, code, v.pickupPayload!.split(":")[2], v.parcels);
    const { id } = await ho.createHandover(db, u.tx01, { kind: "driver_agency", subjects: v.parcels.map((p) => `parcel:${p}`) });
    for (const p of v.parcels) await ho.receiveItem(db, u.kho01, id, p);
    await ho.confirmHandover(db, u.kho01, id, { allowMissing: false });
    await co.startCheck(db, u.kho01, code);
    await inspected(db, u.kho01, code);
    await co.submitCheck(db, u.kho01, code, { parcels: 1, items: 2, weightKg: 6 });
    await co.resolveBlock(db, u.ql01, code, { mode: "approve", reason: "Khách gộp 2 kiện thành 1" });
    expect((await db.query("select code from c_parcels where order_code = $1", [code])).rows).toHaveLength(1);
    expect((await db.query("select 1 from c_custody where subject = $1", [`parcel:${code}-P2`])).rows).toHaveLength(0);
  });
});

describe("COD collected on an order declared without COD", () => {
  test("shows in the COD book and can be paid back", async () => {
    const { code, token } = await quoted({ parcels: 1, codVnd: 0 });
    const v = (await co.customerView(db, token))!;
    await ho.pickup(db, u.tx01, code, v.pickupPayload!.split(":")[2], v.parcels);
    const h1 = await ho.createHandover(db, u.tx01, { kind: "driver_agency", subjects: v.parcels.map((p) => `parcel:${p}`) });
    await ho.receiveItem(db, u.kho01, h1.id, v.parcels[0]);
    await ho.confirmHandover(db, u.kho01, h1.id, { allowMissing: false });
    await co.startCheck(db, u.kho01, code);
    await inspected(db, u.kho01, code);
    await co.submitCheck(db, u.kho01, code, { parcels: 1, items: 2, weightKg: 6 });
    const { code: box } = await bx.createBox(db, u.kho01, { routeId });
    await bx.addToBox(db, u.kho01, box, code, 1);
    await bx.measureBox(db, u.kho01, box, { kg: 6, l: 30, w: 30, h: 30 });
    const sealPic = randomUUID();
    await md.recordMedia(db, u.kho01, { id: sealPic, owner: `box:${box}`, purpose: "seal_departure", kind: "photo", fileName: "s.jpg", mime: "image/jpeg", sizeBytes: 1000 });
    await bx.sealBox(db, u.kho01, box, { sealNo: "S-1", mediaId: sealPic });
    const { code: trip } = await tr.createTrip(db, u.owner, { routeId, driverId: u.xegom.id, partnerId: u.doitac.id });
    const ext = (await db.query<{ ext_code: string }>("select ext_code from c_boxes where code = $1", [box])).rows[0].ext_code;
    const load = await ho.createHandover(db, u.kho01, { kind: "agency_trip", subjects: [`box:${box}`], tripCode: trip });
    await ho.receiveItem(db, u.xegom, load.id, ext);
    await ho.confirmHandover(db, u.xegom, load.id, { allowMissing: false });
    const give = await ho.createHandover(db, u.xegom, { kind: "trip_partner", subjects: [`box:${box}`], tripCode: trip });
    const arr = randomUUID();
    await md.recordMedia(db, u.doitac, { id: arr, owner: `box:${box}`, purpose: "seal_arrival", kind: "photo", fileName: "a.jpg", mime: "image/jpeg", sizeBytes: 1000 });
    await ho.receiveItem(db, u.doitac, give.id, ext, { sealNo: "S-1", mediaId: arr });
    await ho.confirmHandover(db, u.doitac, give.id, { allowMissing: false });
    await pa.deliver(db, u.doitac, code, { collectedVnd: 50000, note: "Người nhận gửi thêm 50.000 cho người gửi" });
    expect((await lg.codBook(db, u.owner)).find((c) => c.code === code)).toMatchObject({ collected: 50000, atPartner: 50000 });
  });
});

describe("guessing limits and sessions", () => {
  test("opening a valid link between wrong guesses does not reset the count", async () => {
    const { token } = await co.createDraft(db, u.ql01, { senderPhone: "0912000111", routeId });
    for (let i = 0; i < 4; i++) expect((await lim.linkGate(db, `sai-${i}`, "203.0.113.5")).status).toBe("invalid");
    expect((await lim.linkGate(db, token, "203.0.113.5")).status).toBe("ok");
    await lim.linkGate(db, "sai-cuoi", "203.0.113.5");
    expect((await lim.linkGate(db, token, "203.0.113.5")).status).toBe("locked");
  });

  test("turning on two-step sign-in signs out the other sessions, keeps this one", async () => {
    const here = await login(db, "ql01@demo.test", PW);
    const other = await login(db, "ql01@demo.test", PW);
    const { secret } = await ts.startTotp(db, here.user);
    await ts.confirmTotp(db, here.user, totpAt(secret, stepOf(Date.now())), here.token);
    const left = (await db.query<{ token_hash: string }>("select token_hash from sessions where user_id = $1", [here.user.id])).rows.length;
    expect(left).toBe(1); // the other session (and the one from beforeEach) are gone
    expect(other.token).not.toBe(here.token);
  });
});

describe("ops", () => {
  test("health: the database is ready when every migration ran", async () => {
    expect(await databaseReady(db)).toBe(true);
    await db.query("delete from schema_migrations where id = '019_audit_indexes'");
    expect(await databaseReady(db)).toBe(false);
  });

  test("a database backup clears .part leftovers of a run that died", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pf-bk-"));
    writeFileSync(join(dir, "pg-20261120-023000.tar.gz.part"), "nua");
    const f = await backupDatabase(db.pglite!, dir, { keep: 3 });
    expect(existsSync(f)).toBe(true);
    expect(readdirSync(dir).filter((x) => x.endsWith(".part"))).toEqual([]);
  });
});

describe("customer declaration photos", () => {
  test("photos sent in parallel cannot pass the per-order cap", async () => {
    const { code } = await co.createDraft(db, u.ql01, { senderPhone: "0912000111", routeId });
    const cust = { type: "customer" as const, orderCode: code, method: "link" };
    const res = await Promise.allSettled(Array.from({ length: md.CUSTOMER_DECLARE_PHOTOS + 5 }, () =>
      md.recordMedia(db, cust, { id: randomUUID(), owner: `order:${code}`, purpose: "declare", kind: "photo", fileName: "p.jpg", mime: "image/jpeg", sizeBytes: 1000 })));
    expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(md.CUSTOMER_DECLARE_PHOTOS);
    expect((await db.query("select 1 from c_media where owner = $1 and purpose = 'declare'", [`order:${code}`])).rows).toHaveLength(md.CUSTOMER_DECLARE_PHOTOS);
  });
});

