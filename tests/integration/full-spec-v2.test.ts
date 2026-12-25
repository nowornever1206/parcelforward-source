// @vitest-environment node
import { vnToday } from "@/lib/format";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { openDatabase, type Db } from "@/server/db";
import { login } from "@/server/auth";
import type { StaffActor } from "@/server/audit";
import * as acc from "@/server/c/accounts";
import * as alerts from "@/server/c/alerts";
import * as bg from "@/server/c/bags";
import * as bx from "@/server/c/boxes";
import * as cust from "@/server/c/customers";
import * as cy from "@/server/c/custody";
import * as dash from "@/server/c/dashboard";
import * as ho from "@/server/c/handover";
import * as md from "@/server/c/media";
import * as co from "@/server/c/orders";
import * as ld from "@/server/c/ledger";
import * as pr from "@/server/c/privacy";
import * as exp from "@/server/c/reportExport";
import * as tr from "@/server/c/trips";
import * as st from "@/server/c/settings";
import { setClock } from "@/server/clock";
import * as ts from "@/server/c/twostep";
import { stepOf, totpAt } from "@/server/totp";
import { inspected, quoteAccepted } from "./flow-helpers";

const PW = "demo-test-password-123";
let db: Db;
const u: Record<string, StaffActor> = {};
let routeId: number;
let mediaSeq = 0;

const declareInput = (over: Partial<co.DeclareInput> = {}): co.DeclareInput => ({
  senderName: "Lê Minh Khách",
  senderAddress: "88 Hai Bà Trưng, Hoàn Kiếm, Hà Nội",
  receiverName: "Phạm Thị Nhận",
  receiverPhone: "0909888777",
  receiverProvince: "TP. Hồ Chí Minh",
  receiverAddress: "22 Nguyễn Huệ, Quận 1",
  deliveryMode: "door",
  payer: "receiver",
  codVnd: 200000,
  parcels: 2,
  weightKg: 4,
  items: [{ name: "Cà phê rang", qty: 3 }],
  noProhibited: true,
  policyAccepted: true,
  ...over,
});

async function photo(actor: StaffActor, owner: string, purpose: md.Purpose) {
  const id = `00000000-0000-4000-9000-${String(++mediaSeq).padStart(12, "0")}`;
  await md.recordMedia(db, actor, { id, owner, purpose, kind: "photo", fileName: "p.jpg", mime: "image/jpeg", sizeBytes: 1200 });
  return id;
}

async function receivedOrder(over: Partial<co.DeclareInput> = {}) {
  const { code, token } = await co.createDraft(db, u.ql01, { senderPhone: "0912345678", routeId });
  await co.declare(db, token, declareInput(over));
  await quoteAccepted(db, u.ql01, code, token);
  const v = (await co.customerView(db, token))!;
  const pin = v.pickupPayload!.split(":")[2];
  await ho.pickup(db, u.tx01, code, pin, v.parcels);
  const { id } = await ho.createHandover(db, u.tx01, { kind: "driver_agency", subjects: v.parcels.map((p) => `parcel:${p}`) });
  const offlineTs = new Date(Date.now() - 120_000).toISOString();
  for (const p of v.parcels) await ho.receiveItem(db, u.kho01, id, p, undefined, `op-${code}-${p}`, offlineTs);
  await ho.confirmHandover(db, u.kho01, id, { allowMissing: false });
  return { code, token, parcels: v.parcels, offlineTs, handoverId: id };
}

beforeEach(async () => {
  db = await openDatabase(undefined, { SEED_DEMO_PASSWORD: PW });
  for (const e of ["owner", "ql01", "kho01", "tx01", "ql02", "kho02", "xegom", "doitac"]) {
    u[e] = (await login(db, `${e}@demo.test`, PW)).user;
  }
  routeId = (await dash.listRoutes(db))[0].id;
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await db.close();
});

describe("Full-Spec V2 Security, Logic & Feature Verification", () => {
  test("Gói 1: blind count hides declared numbers at 'received', blocks post-pickup item edits, eliminates PII oracle, and preserves offline client_at", async () => {
    const { code, token, offlineTs, handoverId } = await receivedOrder();

    // Real offline scan timestamp persisted in DB
    const hoItem = (await db.query<{ client_at: Date | null }>(
      "select client_at from c_handover_items where handover_id = $1 and subject = $2",
      [handoverId, `parcel:${code}-P1`],
    )).rows[0];
    expect(hoItem.client_at).not.toBeNull();
    expect(Math.abs(new Date(hoItem.client_at!).getTime() - new Date(offlineTs).getTime())).toBeLessThan(2000);

    // Blind count enforced BEFORE clicking startCheck (at status === 'received')!
    const preCheckStaff = await co.orderDetail(db, u.kho01, code);
    expect(preCheckStaff.blind).toBe(true);
    expect(preCheckStaff.declared).toBeNull();
    expect(preCheckStaff.parcels).toEqual([]);
    // Custody chain MUST also be hidden while blind count is active (cannot leak parcel count via parcel:...-P1..Pn!)
    expect(await cy.custodyChain(db, u.kho01, code)).toEqual([]);
    // EGM #12: Warehouse staff MUST NOT fetch customer 'declare' photo via direct UUID while blind count is active!
    const declMedia = (await db.query<{ id: string }>("select id from c_media where owner = $1 and purpose = 'declare' limit 1", [`order:${code}`])).rows[0];
    if (declMedia) {
      await expect(md.mediaForViewer(db, u.kho01, declMedia.id)).rejects.toThrow(/Không tìm thấy/);
    }
    const staffRow = (await co.listOrders(db, u.kho01)).find((r) => r.code === code)!;
    expect(staffRow.parcels).toBeNull();

    // Customer cannot alter item count after pickup
    await expect(co.declare(db, token, declareInput({ items: [{ name: "Cà phê rang", qty: 99 }] }))).rejects.toThrow(/số món/);

    // Warehouse counts 3 parcels (mismatch vs 2 declared) -> manager approves -> c_parcels resyncs to 3 rows!
    await co.startCheck(db, u.kho01, code);
    await inspected(db, u.kho01, code);
    await co.submitCheck(db, u.kho01, code, { parcels: 3, items: 3, weightKg: 4 });
    await co.resolveBlock(db, u.ql01, code, { mode: "approve", reason: "Khách gửi thêm 1 kiện" });
    const parcelRows = (await db.query("select code from c_parcels where order_code = $1 order by seq", [code])).rows;
    expect(parcelRows).toHaveLength(3);

    // EGM #11: editOrder enforces checked_parcels <= 50 bound
    const detail = await co.orderDetail(db, u.ql01, code);
    await expect(co.editOrder(db, u.ql01, code, detail.version, { checked_parcels: "501" }, "Thử vượt trần")).rejects.toThrow(/1 đến 500/);

    // PII Oracle eliminated: manager submitting exact stored receiver_phone does NOT throw "Không có gì thay đổi"
    await expect(co.editOrder(db, u.ql01, code, detail.version, { receiver_phone: "0909888777" }, "Xác nhận lại SĐT")).resolves.toBeTruthy();
  });

  test("Gói 1: strict driver box/handover/trip auto-expiry & accurate box-level PIC on incidents", async () => {
    const { code } = await receivedOrder();
    await co.startCheck(db, u.kho01, code);
    await inspected(db, u.kho01, code);
    await co.submitCheck(db, u.kho01, code, { parcels: 2, items: 3, weightKg: 4 });

    const { code: boxCode, extCode } = await bx.createBox(db, u.kho01, { routeId });
    await bx.addToBox(db, u.kho01, boxCode, code, 2);
    await bx.measureBox(db, u.kho01, boxCode, { kg: 4.5, l: 40, w: 30, h: 30 });
    await bx.sealBox(db, u.kho01, boxCode, { sealNo: "SL-100", mediaId: await photo(u.kho01, `box:${boxCode}`, "seal_departure") });

    // Agency pickup driver tx01 CANNOT inspect or upload media to unrelated agency box!
    await expect(bx.boxDetail(db, u.tx01, boxCode)).rejects.toThrow(/Không tìm thấy/);
    await expect(md.assertCanUpload(db, u.tx01, `box:${boxCode}`, "incident")).rejects.toThrow(/Không tìm thấy/);

    // Load box onto trip -> xegom holds the box -> reporting order incident locks PIC = xegom (not kho01!)
    const { code: trip } = await tr.createTrip(db, u.owner, { routeId, driverId: u.xegom.id, partnerId: u.doitac.id });
    const loadHo = await ho.createHandover(db, u.kho01, { kind: "agency_trip", subjects: [`box:${boxCode}`], tripCode: trip });
    await ho.receiveItem(db, u.xegom, loadHo.id, boxCode);
    await ho.confirmHandover(db, u.xegom, loadHo.id, { allowMissing: false });

    // Driver handover access auto-expires once confirmed: after a 30-minute grace so the page the driver is on can
    // show the result (E2E audit 21/11/2026).
    await expect(ho.handoverView(db, u.xegom, loadHo.id)).resolves.toBeTruthy();
    setClock(() => new Date(Date.now() + 31 * 60_000));
    await expect(ho.handoverView(db, u.xegom, loadHo.id)).rejects.toThrow(/Không tìm thấy/);
    setClock(null);

    // Order incident now resolves holder from box custody (xegom) instead of stale parcel custody (kho01)
    const incPhoto = await photo(u.ql01, `order:${code}`, "incident");
    const { id: incId } = await md.reportIncident(db, u.ql01, { subject: `order:${code}`, type: "damaged", note: "Móp cạnh trên xe gom", mediaId: incPhoto });
    const inc = (await co.orderDetail(db, u.ql01, code)).incidents.find((i) => i.id === incId)!;
    expect(inc.holder).toBe(u.xegom.name);

    // Owner can also create trip_partner handover; once handed, xegom immediately loses trip & box access (before closeTrip!)
    const handHo = await ho.createHandover(db, u.owner, { kind: "trip_partner", subjects: [`box:${boxCode}`], tripCode: trip });
    const arrPhoto = await photo(u.doitac, `box:${boxCode}`, "seal_arrival");
    await ho.receiveItem(db, u.doitac, handHo.id, extCode, { sealNo: "SL-100", mediaId: arrPhoto });
    await ho.confirmHandover(db, u.doitac, handHo.id, { allowMissing: false });

    // Goldfish CRITICAL #2: Partner MUST use extCode for box incidents (internal code rejected to stop agency oracle!)
    const partnerIncPhoto = await photo(u.doitac, `box:${boxCode}`, "incident");
    await expect(md.reportIncident(db, u.doitac, { subject: `box:${boxCode}`, type: "damaged", note: "Thử mã nội bộ", mediaId: partnerIncPhoto })).rejects.toThrow(/Không tìm thấy/);
    await expect(md.reportIncident(db, u.doitac, { subject: `box:${extCode}`, type: "damaged", note: "Móp góc thùng khi tới bãi", mediaId: partnerIncPhoto })).resolves.toBeTruthy();

    await expect(bx.boxDetail(db, u.xegom, boxCode)).rejects.toThrow(/Không tìm thấy/);
    // The trip page keeps working 30 minutes after the hand-over (same grace), then the access ends.
    await expect(tr.tripManifest(db, u.xegom, trip)).resolves.toBeTruthy();
    setClock(() => new Date(Date.now() + 31 * 60_000));
    try {
      await expect(tr.tripManifest(db, u.xegom, trip)).rejects.toThrow(/Không tìm thấy/);
    } finally {
      setClock(null);
    }
  });

  test("Gói 1: inter-agency transfer refuses picked_up deadlock and records unbroken custody trail on received orders", async () => {
    await st.saveConsolidationSettings(db, u.owner, { c_transfer_enabled: "1" }); // unit 09: owner turns it on
    const { code: pCode, token: pTok } = await co.createDraft(db, u.ql01, { senderPhone: "0912345679", routeId });
    await co.declare(db, pTok, declareInput());
    await quoteAccepted(db, u.ql01, pCode, pTok);
    const pv = (await co.customerView(db, pTok))!;
    await ho.pickup(db, u.tx01, pCode, pv.pickupPayload!.split(":")[2], pv.parcels);

    // Cannot transfer while driver holds goods in transit (prevents deadlock)
    await expect(co.transferOrderAgency(db, u.ql01, pCode, { toAgencyId: u.ql02.agencyId!, reason: "test" })).rejects.toThrow(/bàn giao về kho/);

    // Transferring received order writes append-only c_custody_moves to destination agency manager
    const { code: rCode } = await receivedOrder();
    await co.transferOrderAgency(db, u.ql01, rCode, { toAgencyId: u.ql02.agencyId!, reason: "Quá tải kho 01" });
    const moves = await cy.custodyChain(db, u.ql02, rCode);
    expect(moves.some((m) => m.reason.includes("Điều chuyển") && m.to === u.ql02.name)).toBe(true);
  });

  test("Gói 2: Remember Me 30-day session", async () => {
    const shortRes = await acc.loginWithLimit(db, "kho01@demo.test", PW, undefined, false);
    const longRes = await acc.loginWithLimit(db, "kho01@demo.test", PW, undefined, true);
    expect(shortRes.remember).toBe(false);
    expect(longRes.remember).toBe(true);
    const diffDays = (longRes.expiresAt.getTime() - shortRes.expiresAt.getTime()) / 86400_000;
    expect(diffDays).toBeGreaterThan(25);

  });

  test("Gói 2: Spec 5.2 Global Customer Profile prefill across agencies (anti-forgery & anti-poisoning pf_cust) + GDPR erase + Spec 5.1 Agency Tariff & Flat-Fee", async () => {
    // Customer declares at Agency 01 on their own device (first claim -> canSetProfileCookie = true)
    const o1 = await co.createDraft(db, u.ql01, { senderPhone: "0988777666", routeId });
    const dec1 = await co.declare(db, o1.token, declareInput({ senderName: "Trần Tái Gửi", senderAddress: "77 Cầu Giấy, Hà Nội" }));
    expect(dec1.canSetProfileCookie).toBe(true);

    // Agency 02 creates a new draft for the SAME phone (without knowing Agency 01's orders)
    const o2 = await co.createDraft(db, u.ql02, { senderPhone: "0988 777 666", routeId });

    // Goldfish CRITICAL #1: Rogue Agency 02 staff opening /k/[token] WITHOUT customer's signed pf_cust cookie sees ZERO PII!
    const unverifiedView = (await co.customerView(db, o2.token))!;
    expect(unverifiedView.customerCode).toBeNull();
    expect(unverifiedView.senderNamePrefill).toBe("");
    expect(unverifiedView.senderAddressPrefill).toBe("");

    // EGM BLOCKER #1: Even if Rogue Agency 02 staff submits cDeclare(o2.token) in incognito to forge pf_cust
    // or poison the victim's global c_customers profile, BOTH cookie minting and global overwrite are BLOCKED!
    const rogueDec = await co.declare(db, o2.token, declareInput({ senderName: "POISONED NAME", senderAddress: "FAKE ADDR" }));
    expect(rogueDec.canSetProfileCookie).toBe(false);
    const intactProfile = await cust.customerProfileByPhone(db, "0988777666");
    expect(intactProfile?.fullName).toBe("Trần Tái Gửi");
    expect(intactProfile?.defaultAddress).toBe("77 Cầu Giấy, Hà Nội");

    // Logged-in staff device (isStaffDevice: true) on a brand-new customer phone ALSO never mints pf_cust or writes c_customers!
    const oStaff = await co.createDraft(db, u.ql01, { senderPhone: "0977111222", routeId });
    const staffDec = await co.declare(db, oStaff.token, declareInput({ senderName: "Khách Khai Tại Quầy" }), { isStaffDevice: true });
    expect(staffDec.canSetProfileCookie).toBe(false);
    expect((await cust.customerProfileByPhone(db, "0977111222"))?.fullName).toBeNull();

    // Returning customer opening /k/[token3] on their own device (with verified version-bound pf_cust cookie) gets seamless prefill!
    const o3 = await co.createDraft(db, u.ql02, { senderPhone: "0988 777 666", routeId });
    const verifiedView = (await co.customerView(db, o3.token, { id: dec1.customerId, version: dec1.customerVersion }))!;
    expect(verifiedView.customerCode).toMatch(/^KH-[2-9A-Z]{6}$/);
    expect(verifiedView.senderNamePrefill).toBe("Trần Tái Gửi");
    expect(verifiedView.senderAddressPrefill).toBe("77 Cầu Giấy, Hà Nội");
    // Stale profile version cookie is rejected!
    const staleView = (await co.customerView(db, o3.token, { id: dec1.customerId, version: dec1.customerVersion + 1 }))!;
    expect(staleView.senderNamePrefill).toBe("");
    // Agency 02 still cannot see Agency 01's order
    expect((await co.listOrders(db, u.ql02)).map((x) => x.code)).not.toContain(o1.code);

    // Agency 01 sets its own Ledger 1 customer tariff (25,000 VND/kg, min 80,000 VND)
    await cust.saveAgencyRate(db, u.ql01, { routeId, ratePerKgVnd: 25000, minFeeVnd: 80000 });
    const d1 = await co.orderDetail(db, u.ql01, o1.code);
    expect(d1.estimateVnd).toBe(100000); // 4 kg × 25,000 > min 80,000 (Owner's route rate was 10,000!)

    // EGM #8: Agency flat-rate tariff (ratePerKgVnd = 0, minFeeVnd = 65,000) MUST NOT fall back to Owner wholesale rate!
    await cust.saveAgencyRate(db, u.ql01, { routeId, ratePerKgVnd: 0, minFeeVnd: 65000 });
    const d1Flat = await co.orderDetail(db, u.ql01, o1.code);
    expect(d1Flat.estimateVnd).toBe(65000);

    // Cancel & GDPR erase also wipes c_customers profile and bumps profile_version
    await co.cancelOrder(db, u.ql01, o1.code, "hủy test");
    await co.cancelOrder(db, u.ql02, o2.code, "hủy test");
    await co.cancelOrder(db, u.ql02, o3.code, "hủy test");
    await pr.eraseSubject(db, u.owner, "0988777666");
    expect(await cust.customerProfileByPhone(db, "0988777666")).toBeNull();
  });

  test("Gói 3: 3-digit Agency Code, Numeric Box Mode, SPX Master Bagging 1-tap handover, Excel (.xlsx), Binary PDF, ZIP bundle & SLA Sweep", async () => {
    // 3-digit Agency Code
    await dash.createAgency(db, u.owner, { code: "105", name: "Đại lý Miền Trung 105" });
    expect((await dash.listAgencies(db)).some((a) => a.code === "105")).toBe(true);

    // Optional numeric box code mode (Spec 2)
    await db.query("insert into settings (key, value) values ('c_box_code_mode', '\"numeric\"') on conflict (key) do update set value = excluded.value");
    const { code: oCode } = await receivedOrder();
    await co.startCheck(db, u.kho01, oCode);
    await inspected(db, u.kho01, oCode);
    await co.submitCheck(db, u.kho01, oCode, { parcels: 2, items: 3, weightKg: 4 });

    const b1 = await bx.createBox(db, u.kho01, { routeId });
    const b2 = await bx.createBox(db, u.kho01, { routeId });
    expect(b1.code).toBe("01-000001");
    expect(b2.code).toBe("01-000002");

    for (const bc of [b1.code, b2.code]) {
      await bx.addToBox(db, u.kho01, bc, oCode, 1);
      await bx.measureBox(db, u.kho01, bc, { kg: 3, l: 30, w: 30, h: 30 });
      await bx.sealBox(db, u.kho01, bc, { sealNo: `S-${bc}`, mediaId: await photo(u.kho01, `box:${bc}`, "seal_departure") });
    }

    // SPX Master Bagging: group both sealed boxes into 1 Master Bag with 1 seal photo
    const bag = await bg.createMasterBag(db, u.kho01, { routeId });
    expect(bag.code).toMatch(/^BG-01-[2-9A-Z]{6}$/);
    await bg.addBoxToMasterBag(db, u.kho01, bag.code, b1.code);
    await bg.addBoxToMasterBag(db, u.kho01, bag.code, b2.code);
    await bg.sealMasterBag(db, u.kho01, bag.code, { sealNo: "BAG-SEAL-99", mediaId: await photo(u.kho01, `bag:${bag.code}`, "seal_departure") });
    expect((await dash.resolveScan(db, u.kho01, bag.code)).href).toBe(`/ops/bags/${bag.code}`);

    // Goldfish HIGH #4: Cross-agency bag handover MUST reject without leaking Agency 01 box codes
    const { code: trip } = await tr.createTrip(db, u.owner, { routeId, driverId: u.xegom.id, partnerId: u.doitac.id });
    const crossBagErr = await ho.createHandover(db, u.kho02, { kind: "agency_trip", subjects: [`bag:${bag.code}`], tripCode: trip }).catch((e) => e as Error);
    expect(crossBagErr).toBeInstanceOf(Error);
    expect((crossBagErr as Error).message).toMatch(/không thuộc quyền thao tác|Không tìm thấy/);
    expect((crossBagErr as Error).message).not.toContain(b1.code);
    expect((crossBagErr as Error).message).not.toContain(b2.code);

    // 1-tap handover using `bag:` expands into both boxes transparently!
    const loadHo = await ho.createHandover(db, u.kho01, { kind: "agency_trip", subjects: [`bag:${bag.code}`], tripCode: trip });
    const hv = await ho.handoverView(db, u.ql01, loadHo.id);
    expect(hv.items).toHaveLength(2);
    expect(hv.items[0].bagCode).toBe(bag.code);

    // EGM #4: Driver can view Master Bag during pending agency_trip handover & receive ALL boxes in 1 bag scan!
    const driverBagView = await bg.masterBagDetail(db, u.xegom, bag.code);
    expect(driverBagView.boxes).toHaveLength(2);
    await ho.receiveItem(db, u.xegom, loadHo.id, bag.code);
    await ho.confirmHandover(db, u.xegom, loadHo.id, { allowMissing: false });
    expect((await bg.masterBagDetail(db, u.owner, bag.code)).status).toBe("in_trip");

    // EGM #5: Arrival seal_mismatch holds box WITHOUT transferring custody to partner, so after admin release driver can re-handover!
    const partnerHo = await ho.createHandover(db, u.xegom, { kind: "trip_partner", subjects: [`box:${b1.code}`], tripCode: trip });
    const badSealPhoto = await photo(u.doitac, `box:${b1.code}`, "seal_arrival");
    await ho.receiveItem(db, u.doitac, partnerHo.id, b1.extCode, { sealNo: "WRONG-SEAL-999", mediaId: badSealPhoto });
    // Re-scanning same held item is idempotent (no duplicate incident)
    await ho.receiveItem(db, u.doitac, partnerHo.id, b1.extCode, { sealNo: "WRONG-SEAL-888", mediaId: badSealPhoto });
    await ho.confirmHandover(db, u.doitac, partnerHo.id, { allowMissing: false });
    const heldIncCount = (await db.query<{ c: number }>("select count(*)::int as c from c_incidents where subject = $1 and type = 'seal_mismatch'", [`box:${b1.code}`])).rows[0].c;
    expect(Number(heldIncCount)).toBe(1);
    await bx.releaseHeldBox(db, u.owner, b1.code, "Đã xác minh niêm phong");
    // Driver still holds custody after release and can create a fresh trip_partner handover!
    await expect(ho.createHandover(db, u.xegom, { kind: "trip_partner", subjects: [`box:${b1.code}`], tripCode: trip })).resolves.toBeTruthy();

    // Binary PDF, Multi-Sheet Excel (.xlsx) w/ formula neutralization, Bundled ZIP (Excel + PDFs), & date range validation
    const today = vnToday();
    await expect(ld.periodReport(db, u.owner, "2026-02-31", "2026-02-31")).rejects.toThrow(/hợp lệ/i);
    await expect(ld.periodReport(db, u.owner, "2026-05-10", "2026-05-01")).rejects.toThrow(/nhỏ hơn/i);
    await expect(exp.buildPeriodZipBundle(db, u.owner, "2026-01-01", "2026-03-01")).rejects.toThrow(/tối đa 31 ngày/i);
    // CSV keeps negative numbers numeric (not stringified with ')
    const csvSample = ld.reportCsv([{ agencyCode: "01", agencyName: "A", ordersCreated: 1, ordersDelivered: 0, boxesSealed: 0, freightVnd: 0, paidVnd: 0, balanceVnd: -500000, codCollectedVnd: 0, codPaidVnd: 0 }], today, today);
    expect(csvSample).toContain(",-500000,");
    // Inject a whitespace-prefixed spreadsheet formula payload into an agency name to verify ExcelJS neutralizes it
    await db.query("update agencies set name = ' =CMD(\"calc\")' where code = '105'");
    const pdfBytes = await exp.buildOrderPdf(db, u.owner, oCode);
    expect(Buffer.from(pdfBytes.slice(0, 5)).toString("ascii")).toBe("%PDF-");

    const xlsxBuf = await exp.buildPeriodExcelBuffer(db, u.owner, today, today);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(xlsxBuf as unknown as ArrayBuffer);
    expect(wb.worksheets.map((w) => w.name)).toEqual(["Tong hop Dai ly", "Chi tiet Don hang", "So Cong no Chu-Dai ly"]);
    const summarySheet = wb.getWorksheet("Tong hop Dai ly")!;
    const agency105Row = summarySheet.getSheetValues().find((r) => Array.isArray(r) && r[1] === "105") as unknown[];
    expect(String(agency105Row[2])).toBe("' =CMD(\"calc\")");

    const { buf: zipBuf } = await exp.buildPeriodZipBundle(db, u.owner, today, today); // unit 10a: also returns the row count
    const zip = await JSZip.loadAsync(zipBuf);
    expect(zip.file(`bao-cao-${today}-${today}.xlsx`)).not.toBeNull();
    expect(zip.file(`chung-tu-pdf/${oCode}.pdf`)).not.toBeNull();

    // Background SLA sweep runs cleanly & deduplicates alerts
    await db.query("update c_orders set updated_at = now() - interval '100 hours' where code = $1", [oCode]);
    const sweep1 = await alerts.runSlaSweep(db);
    expect(sweep1.alerted).toBeGreaterThanOrEqual(1);
    const sweep2 = await alerts.runSlaSweep(db);
    expect(sweep2.alerted).toBe(0); // deduplicated within 4-hour window

    // Audit 21/11/2026: after 3 reminders it is once a day, not every 4 hours forever.
    const slaCount = async () => Number((await db.query<{ c: number }>("select count(*)::int as c from c_notifications where kind = 'sla' and subject = $1", [oCode])).rows[0].c);
    for (let i = 0; i < 3; i++) {
      await db.query("update c_notifications set created_at = created_at - interval '5 hours' where kind = 'sla' and subject = $1", [oCode]);
      await alerts.runSlaSweep(db);
    }
    expect(await slaCount()).toBe(3);
    await db.query("update c_notifications set created_at = created_at - interval '5 hours' where kind = 'sla' and subject = $1", [oCode]);
    await alerts.runSlaSweep(db);
    expect(await slaCount()).toBe(3); // 5 hours later: still quiet
    await db.query("update c_notifications set created_at = created_at - interval '20 hours' where kind = 'sla' and subject = $1", [oCode]);
    await alerts.runSlaSweep(db);
    expect(await slaCount()).toBe(4); // a day later: one more
  });
});
