// @vitest-environment node
import { describe, expect, test } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { openDatabase, type Db } from "@/server/db";
import { login, userForToken } from "@/server/auth";
import type { StaffActor } from "@/server/audit";
import { loginWithLimit } from "@/server/c/accounts";
import * as dash from "@/server/c/dashboard";
import * as co from "@/server/c/orders";
import * as ho from "@/server/c/handover";
import * as bx from "@/server/c/boxes";
import * as md from "@/server/c/media";
import * as asg from "@/server/c/assign";
import * as tr from "@/server/c/trips";
import * as pa from "@/server/c/partner";

// 100-session concurrency, race-condition, H5 idempotency & cross-agency isolation test.
// Run with:
//   $env:LOAD="1"; npx vitest run --config vitest.load.mts tests/load/sessions-100-work.test.ts

const PW = "mat-khau-100-phien-2026";
const TOTAL_USERS = 100;

type SessionCtx = {
  email: string;
  role: StaffActor["role"];
  agencyCode: string | null;
  token: string;
  user: StaffActor;
};

const declarePayload = (i: number): co.DeclareInput => ({
  senderName: `Khách Gửi ${i}`,
  senderAddress: `${10 + i} Nguyễn Trãi, Hà Nội`,
  receiverName: `Người Nhận ${i}`,
  receiverPhone: `090${String(1000000 + i)}`,
  receiverProvince: "TP. Hồ Chí Minh",
  receiverAddress: `${20 + i} Lê Lợi, Quận 1`,
  deliveryMode: "door",
  payer: "receiver",
  codVnd: 250000,
  parcels: 2,
  weightKg: 4,
  items: [{ name: `Hàng mẫu ${i}`, qty: 2 }],
  noProhibited: true,
  policyAccepted: true,
});

async function seedPhoto(db: Db, actor: Parameters<typeof md.recordMedia>[1], owner: string, purpose: md.Purpose) {
  const id = randomUUID();
  await md.recordMedia(db, actor, {
    id,
    owner,
    purpose,
    kind: "photo",
    fileName: `${purpose}.jpg`,
    mime: "image/jpeg",
    sizeBytes: 120_000,
  });
  return id;
}

describe.runIf(process.env.LOAD === "1")("100 phiên đăng nhập & làm việc đồng thời (concurrency + security + H5)", () => {
  test("100 user thuộc 4 đại lý & 5 vai trò đăng nhập, thao tác nghiệp vụ, đua race-condition & kiểm tra chống rò rỉ", async () => {
    const dir = mkdtempSync(join(tmpdir(), "load-100-work-"));
    const db = await openDatabase(join(dir, "pg"), { SEED_DEMO_PASSWORD: PW });

    try {
      const ownerLogin = await login(db, "owner@demo.test", PW);
      const owner = ownerLogin.user;
      const routeId = Number((await dash.listRoutes(db)).find((r) => !r.international)!.id);

      // Ensure 4 active agencies: 01, 02 (seeded), plus 03, 04
      await dash.createAgency(db, owner, { code: "03", name: "Đại lý 03" });
      await dash.createAgency(db, owner, { code: "04", name: "Đại lý 04" });
      const agencies = (await db.query<{ id: number; code: string }>("select id, code from agencies where code in ('01','02','03','04') order by code")).rows;
      expect(agencies.map((a) => a.code)).toEqual(["01", "02", "03", "04"]);

      // Build exactly 100 accounts across 4 agencies & 5 roles:
      // 1 owner + 4 managers + 48 staff (12/agency) + 32 drivers (8/agency) + 15 partners = 100
      const roster: { email: string; role: StaffActor["role"]; agencyCode: string | null }[] = [
        { email: "owner@demo.test", role: "admin", agencyCode: null },
      ];

      for (const ag of agencies) {
        const mgrEmail = `mgr-${ag.code}@load.test`;
        await dash.createAccount(db, owner, { email: mgrEmail, name: `QL ${ag.code}`, role: "manager", agencyId: Number(ag.id), password: PW });
        roster.push({ email: mgrEmail, role: "manager", agencyCode: ag.code });

        for (let s = 1; s <= 12; s++) {
          const email = `staff-${ag.code}-${String(s).padStart(2, "0")}@load.test`;
          await dash.createAccount(db, owner, { email, name: `Kho ${ag.code}-${s}`, role: "staff", agencyId: Number(ag.id), password: PW });
          roster.push({ email, role: "staff", agencyCode: ag.code });
        }
        for (let d = 1; d <= 8; d++) {
          const email = `drv-${ag.code}-${String(d).padStart(2, "0")}@load.test`;
          await dash.createAccount(db, owner, { email, name: `Tài xế ${ag.code}-${d}`, role: "driver", agencyId: Number(ag.id), password: PW });
          roster.push({ email, role: "driver", agencyCode: ag.code });
        }
      }
      for (let p = 1; p <= 15; p++) {
        const email = `partner-${String(p).padStart(2, "0")}@load.test`;
        await dash.createAccount(db, owner, { email, name: `Đối tác ${p}`, role: "partner", agencyId: null, password: PW });
        roster.push({ email, role: "partner", agencyCode: null });
      }
      expect(roster).toHaveLength(TOTAL_USERS);

      // 1. Concurrent login of all 100 users + concurrent token verification
      const tLogin0 = performance.now();
      const sessions: SessionCtx[] = await Promise.all(
        roster.map(async (r) => {
          const res = await loginWithLimit(db, r.email, PW);
          return { ...r, token: res.token, user: res.user };
        }),
      );
      const loginWallMs = performance.now() - tLogin0;
      expect(sessions).toHaveLength(TOTAL_USERS);
      expect(new Set(sessions.map((s) => s.token)).size).toBe(TOTAL_USERS);

      const verified = await Promise.all(sessions.map((s) => userForToken(db, s.token)));
      expect(verified.every((v, idx) => v !== null && v.id === sessions[idx].user.id && v.role === sessions[idx].role && v.agencyId === sessions[idx].user.agencyId)).toBe(true);

      const byRole = (role: StaffActor["role"], ag?: string) =>
        sessions.filter((s) => s.role === role && (ag === undefined || s.agencyCode === ag));

      // 2. Concurrent order creation across 4 agencies (40 orders simultaneously: 10 per agency)
      const managers = byRole("manager");
      const draftResults = await Promise.all(
        managers.flatMap((mgr, mIdx) =>
          Array.from({ length: 10 }, (_, k) => {
            const idx = mIdx * 10 + k;
            return co.createDraft(db, mgr.user, {
              senderPhone: `091${String(2000000 + idx)}`,
              routeId,
            }).then((d) => ({ ...d, agencyCode: mgr.agencyCode!, mgr, idx }));
          }),
        ),
      );
      expect(new Set(draftResults.map((d) => d.code)).size).toBe(40);

      // 3. Concurrent customer declaration + declare photo + quote + confirmQuote across all 40 orders
      await Promise.all(
        draftResults.map(async (d) => {
          await co.declare(db, d.token, declarePayload(d.idx));
          await seedPhoto(db, { type: "customer", orderCode: d.code, method: "link" }, `order:${d.code}`, "declare");
          await co.quoteOrder(db, d.mgr.user, d.code, { feeVnd: 150000, note: "Báo giá tải" });
          await co.confirmQuote(db, d.token, { termsAccepted: true, feeVnd: 150000 });
        }),
      );

      // 4. Concurrent pickup + driver_agency handover + H5 concurrent duplicate opId replay test
      const processedOrders = await Promise.all(
        draftResults.map(async (d, idx) => {
          const agDrivers = byRole("driver", d.agencyCode);
          const agStaff = byRole("staff", d.agencyCode);
          const drv = agDrivers[idx % agDrivers.length];
          const staffA = agStaff[idx % agStaff.length];
          const staffB = agStaff[(idx + 1) % agStaff.length];

          const view = (await co.customerView(db, d.token))!;
          const pin = view.pickupPayload!.split(":")[2];
          await ho.pickup(db, drv.user, d.code, pin, view.parcels);

          const { id: hoId } = await ho.createHandover(db, drv.user, {
            kind: "driver_agency",
            subjects: view.parcels.map((p) => `parcel:${p}`),
          });

          // H5 race test: fire the SAME opId 3 times concurrently for parcel[0]!
          const replayOpId = `op-ho-${d.code.replace(/[^A-Za-z0-9]/g, "")}-1`;
          const replayOutcomes = await Promise.all([
            ho.receiveItem(db, staffA.user, hoId, view.parcels[0], undefined, replayOpId),
            ho.receiveItem(db, staffA.user, hoId, view.parcels[0], undefined, replayOpId),
            ho.receiveItem(db, staffA.user, hoId, view.parcels[0], undefined, replayOpId),
          ]);
          expect(replayOutcomes.filter((r) => !r.replayed).length).toBe(1);
          expect(replayOutcomes.filter((r) => r.replayed).length).toBe(2);

          await ho.receiveItem(db, staffA.user, hoId, view.parcels[1], undefined, `op-ho-${d.code.replace(/[^A-Za-z0-9]/g, "")}-2`);
          await ho.confirmHandover(db, staffA.user, hoId, { allowMissing: false });

          // Scan-to-Own race + G1 explicit assignment enforcement:
          await co.claimOrderPic(db, staffB.user, `${d.code}-P1`);
          await asg.assignOrder(db, d.mgr.user, d.code, staffA.user.id);
          await expect(co.claimOrderPic(db, staffB.user, d.code)).rejects.toThrow();

          // Warehouse blind check + inspect photo + submitCheck
          await co.startCheck(db, staffA.user, d.code);
          await seedPhoto(db, staffA.user, `order:${d.code}`, "inspect");
          const chk = await co.submitCheck(db, staffA.user, d.code, { parcels: 2, items: 2, weightKg: 4 });
          expect(chk.blocked).toBe(false);

          // Box creation + H5 concurrent duplicate box_add opId race test!
          const { code: boxCode, extCode } = await bx.createBox(db, staffA.user, { routeId });
          const boxOpId = `op-bx-${d.code.replace(/[^A-Za-z0-9]/g, "")}-1`;
          const boxAddResults = await Promise.all([
            bx.addToBox(db, staffA.user, boxCode, d.code, 1, boxOpId),
            bx.addToBox(db, staffA.user, boxCode, d.code, 1, boxOpId),
            bx.addToBox(db, staffA.user, boxCode, d.code, 1, boxOpId),
          ]);
          expect(boxAddResults.filter((r) => !r.replayed).length).toBe(1);
          // Add the 2nd parcel with a fresh opId -> total parcels in box MUST be exactly 2, never 4!
          await bx.addToBox(db, staffA.user, boxCode, d.code, 1, `op-bx-${d.code.replace(/[^A-Za-z0-9]/g, "")}-2`);
          const itemSum = (await db.query<{ p: number }>("select parcels as p from c_box_items where box_code = $1 and order_code = $2", [boxCode, d.code])).rows[0].p;
          expect(Number(itemSum)).toBe(2);

          await bx.measureBox(db, staffA.user, boxCode, { kg: 4, l: 30, w: 20, h: 20 });
          const sealMediaId = await seedPhoto(db, staffA.user, `box:${boxCode}`, "seal_departure");
          await bx.sealBox(db, staffA.user, boxCode, { sealNo: `SL-${idx}`, mediaId: sealMediaId });

          return { ...d, boxCode, extCode, staffA, staffB, drv };
        }),
      );

      expect(new Set(processedOrders.map((p) => p.boxCode)).size).toBe(40);
      expect(new Set(processedOrders.map((p) => p.extCode)).size).toBe(40);

      // 5. Trip & Blind Shipping check with 15 partners active concurrently
      const partner01 = byRole("partner")[0];
      const tripDriver = byRole("driver", "01")[0];
      const { code: tripCode } = await tr.createTrip(db, owner, { routeId, driverId: tripDriver.user.id, partnerId: partner01.user.id });
      const sampleOrder01 = processedOrders.find((p) => p.agencyCode === "01")!;
      const { id: agTripHoId } = await ho.createHandover(db, sampleOrder01.mgr.user, {
        kind: "agency_trip",
        tripCode,
        subjects: [`box:${sampleOrder01.boxCode}`],
      });
      await ho.receiveItem(db, tripDriver.user, agTripHoId, sampleOrder01.boxCode);
      await ho.confirmHandover(db, tripDriver.user, agTripHoId, { allowMissing: false });

      const { id: partnerHoId } = await ho.createHandover(db, tripDriver.user, {
        kind: "trip_partner",
        tripCode,
        subjects: [`box:${sampleOrder01.boxCode}`],
      });
      const arrivalMediaId = await seedPhoto(db, partner01.user, `box:${sampleOrder01.boxCode}`, "seal_arrival");
      await ho.receiveItem(db, partner01.user, partnerHoId, sampleOrder01.extCode, { sealNo: `SL-${sampleOrder01.idx}`, mediaId: arrivalMediaId });
      await ho.confirmHandover(db, partner01.user, partnerHoId, { allowMissing: false });

      const partnerView = await pa.partnerTrip(db, partner01.user, tripCode);
      const serializedPartner = JSON.stringify(partnerView);
      expect(serializedPartner).not.toContain(`Khách Gửi ${sampleOrder01.idx}`);
      expect(serializedPartner).not.toContain(`091${String(2000000 + sampleOrder01.idx)}`);
      expect(serializedPartner).not.toContain(sampleOrder01.boxCode);
      expect(serializedPartner).toContain(sampleOrder01.extCode);

      // 6. All 100 active sessions simultaneously reading dashboards + cross-agency attack checks
      const ag01Sample = processedOrders.find((p) => p.agencyCode === "01")!;
      const ag02Sample = processedOrders.find((p) => p.agencyCode === "02")!;

      const tStorm0 = performance.now();
      await Promise.all(
        sessions.map(async (s) => {
          if (s.role === "partner") {
            const trips = await pa.partnerTrips(db, s.user);
            if (s.user.id !== partner01.user.id) {
              expect(trips).toHaveLength(0);
              await expect(pa.partnerTrip(db, s.user, tripCode)).rejects.toThrow();
            }
            // Partner MUST NEVER access internal order detail
            await expect(co.orderDetail(db, s.user, ag01Sample.code)).rejects.toThrow();
            return;
          }

          // Normal operational reads for all non-partner sessions
          const opsReads: Promise<unknown>[] = [
            dash.statusCounts(db, s.user),
            dash.notifications(db, s.user),
            co.listOrders(db, s.user),
          ];
          if (s.role === "driver") {
            opsReads.push(ho.parcelsHeldBy(db, s.user));
            await expect(dash.boxStatusCounts(db, s.user)).rejects.toThrow();
            await expect(dash.slaAlerts(db, s.user)).rejects.toThrow();
          } else {
            opsReads.push(dash.boxStatusCounts(db, s.user), dash.slaAlerts(db, s.user));
          }
          await Promise.all(opsReads);

          // Cross-agency isolation under full concurrency:
          if (s.agencyCode && s.agencyCode !== "01") {
            await expect(co.orderDetail(db, s.user, ag01Sample.code)).rejects.toThrow();
            await expect(bx.boxDetail(db, s.user, ag01Sample.boxCode)).rejects.toThrow();
          }
          if (s.agencyCode && s.agencyCode !== "02") {
            await expect(co.orderDetail(db, s.user, ag02Sample.code)).rejects.toThrow();
            await expect(bx.boxDetail(db, s.user, ag02Sample.boxCode)).rejects.toThrow();
          }
        }),
      );
      const stormWallMs = performance.now() - tStorm0;

      // 7. Global DB invariants after 100-session workload
      const sessionRows = (await db.query<{ n: number }>("select count(*)::int as n from sessions")).rows[0].n;
      expect(sessionRows).toBeGreaterThanOrEqual(TOTAL_USERS);
      const auditRows = (await db.query<{ n: number }>("select count(*)::int as n from audit_log")).rows[0].n;
      expect(auditRows).toBeGreaterThan(200);

      console.info(
        `[100-session test] 100 concurrent logins: ${(loginWallMs / 1000).toFixed(2)}s | ` +
        `100 concurrent active sessions + isolation storm: ${(stormWallMs / 1000).toFixed(2)}s | ` +
        `sessions=${sessionRows}, audit_log=${auditRows}`,
      );
    } finally {
      await db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 300_000);
});
