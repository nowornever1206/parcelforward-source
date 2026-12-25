// @vitest-environment node
import { describe, expect, test } from "vitest";
import { appendFileSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, type Db } from "@/server/db";
import { login } from "@/server/auth";
import type { StaffActor } from "@/server/audit";
import { loginWithLimit } from "@/server/c/accounts";
import * as co from "@/server/c/orders";
import * as ho from "@/server/c/handover";
import * as bx from "@/server/c/boxes";
import * as md from "@/server/c/media";
import * as tr from "@/server/c/trips";
import * as pa from "@/server/c/partner";
import * as lg from "@/server/c/ledger";
import * as dash from "@/server/c/dashboard";
import { compactEmbedded, housekeeping, purgeMedia } from "@/server/c/retention";

// "Chạy liên tục nhiều tuần" (20/11/2026): how fast the database and the photo store grow, which tables grow
// without limit, and whether the screens slow down as data piles up.
//
// Every simulated day: ORDERS orders go the full domestic way through the same service functions the screens
// use (declare photo x2, inspection photo, seal and arrival photo per box, delivery photo, at the real size
// a phone uploads after resizing), staff open each order page a few times, everyone signs in, COD goes
// through all hops, the nightly photo clean-up runs, then the clock moves one day forward (every timestamp
// in the database is shifted back one day, so retention and reports see real ages).
// Then the data is multiplied to a year of a busy network and the main screens are timed again.
//
//   LOAD=1 npx vitest run --config vitest.load.mts tests/load/weeks.test.ts
//   LOAD_WEEKS=8 LOAD_ORDERS=30 LOAD_LOGINS=100 LOAD_BULK=100000 ... (defaults below)
// Report: .claude/load-weeks.txt

const WEEKS = Number(process.env.LOAD_WEEKS ?? 8);
const ORDERS = Number(process.env.LOAD_ORDERS ?? 30); // per day, one agency
const LOGINS = Number(process.env.LOAD_LOGINS ?? 100); // sign-ins per day across all staff
const VIEWS = Number(process.env.LOAD_VIEWS ?? 8); // staff openings of each order page
const BULK = Number(process.env.LOAD_BULK ?? 100_000); // orders after multiplying (a year of a busy network)
const PHOTO = 460_000; // bytes: a 12 MP phone photo after on-device resize (measured in photo-resize.spec)
const PER_BOX = 5;
const PW = "demo-test-password-123";
const REPORT = process.env.LOAD_REPORT ?? ".claude/load-weeks.txt";
const line = (s = "") => appendFileSync(REPORT, `${s}\n`);
const mb = (b: number) => `${(b / 1048576).toFixed(1)} MB`;
const gb = (b: number) => `${(b / 1073741824).toFixed(2)} GB`;

function dirBytes(dir: string): number {
  let t = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    t += e.isDirectory() ? dirBytes(p) : statSync(p).size;
  }
  return t;
}

async function median(fn: () => Promise<unknown>, n = 5) {
  const ms: number[] = [];
  for (let i = 0; i < n; i++) { const s = performance.now(); await fn(); ms.push(performance.now() - s); }
  return ms.sort((a, b) => a - b)[Math.floor(n / 2)];
}

describe.runIf(process.env.LOAD === "1")("chạy liên tục nhiều tuần", () => {
  test("cơ sở dữ liệu và kho ảnh theo tuần, rồi tốc độ khi dữ liệu lớn", async () => {
    const dir = mkdtempSync(join(tmpdir(), "load-weeks-"));
    const dataDir = join(dir, "pg");
    writeFileSync(REPORT, `Chạy liên tục ${WEEKS} tuần · ${ORDERS} đơn/ngày · ${LOGINS} lần đăng nhập/ngày · ${VIEWS} lượt mở trang mỗi đơn · ảnh ${PHOTO / 1000} KB\n${new Date().toISOString()}\n\n`);
    let db: Db | null = null;
    try {
      db = await openDatabase(dataDir, { SEED_DEMO_PASSWORD: PW });
      if (!db.pglite) throw new Error("Mô phỏng chỉ chạy trên cơ sở dữ liệu nhúng (cần dời giờ toàn bộ dữ liệu).");
      const d = db;
      const u: Record<string, StaffActor> = {};
      const emails = ["owner", "ql01", "kho01", "tx01", "ql02", "kho02", "tx02", "xegom", "doitac"];
      for (const e of emails) u[e] = (await login(d, `${e}@demo.test`, PW)).user;
      const routeId = (await dash.listRoutes(d)).find((r) => !r.international)!.id;

      let seq = 0;
      const photo = async (actor: StaffActor | null, owner: string, purpose: md.Purpose, orderCode?: string) => {
        const id = `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;
        const who = actor ?? { type: "customer" as const, orderCode: orderCode!, method: "link" };
        await md.recordMedia(d, who, { id, owner, purpose, kind: "photo", fileName: "p.jpg", mime: "image/jpeg", sizeBytes: PHOTO });
        return id;
      };

      // Every timestamp column, to move the whole database one day into the past at the end of each day.
      const tsCols = (await d.query<{ t: string; c: string }>(
        `select table_name as t, column_name as c from information_schema.columns
          where table_schema = 'public' and data_type in ('timestamp with time zone', 'timestamp without time zone', 'date')`,
      )).rows;
      const byTable = new Map<string, string[]>();
      for (const r of tsCols) byTable.set(r.t, [...(byTable.get(r.t) ?? []), r.c]);
      async function nextDay() {
        await d.query("set session_replication_role = replica"); // lift the append-only triggers for the time shift only
        for (const [t, cols] of byTable) await d.query(`update ${t} set ${cols.map((c) => `${c} = ${c} - interval '1 day'`).join(", ")}`);
        await d.query("set session_replication_role = origin");
      }

      const orderDay = async (day: number) => {
        const codes: string[] = [];
        for (let i = 0; i < ORDERS; i++) {
          const { code, token } = await co.createDraft(d, u.ql01, { senderPhone: `09${String(10_000_000 + day * 1000 + i)}`, routeId });
          await co.declare(d, token, {
            senderName: "Nguyễn Văn Gửi", senderAddress: "12 Phố Huế, Hà Nội", receiverName: "Trần Thị Nhận", receiverPhone: "0909123456",
            receiverProvince: "TP. Hồ Chí Minh", receiverAddress: "34 Lê Lợi, Quận 1", deliveryMode: "door", payer: "receiver", codVnd: 500000,
            parcels: 2, weightKg: 6, items: [{ name: "Áo khoác", qty: 2 }], noProhibited: true, policyAccepted: true,
          });
          await photo(null, `order:${code}`, "declare", code);
          await photo(null, `order:${code}`, "declare", code);
          await co.quoteOrder(d, u.ql01, code, { feeVnd: 120000 });
          await co.confirmQuote(d, token, { termsAccepted: true, feeVnd: 120000 });
          const v = (await co.customerView(d, token))!;
          await ho.pickup(d, u.tx01, code, v.pickupPayload!.split(":")[2], v.parcels);
          const h = await ho.createHandover(d, u.tx01, { kind: "driver_agency", subjects: v.parcels.map((p) => `parcel:${p}`) });
          for (const p of v.parcels) await ho.receiveItem(d, u.kho01, h.id, p);
          await ho.confirmHandover(d, u.kho01, h.id, { allowMissing: false });
          await co.startCheck(d, u.kho01, code);
          await photo(u.kho01, `order:${code}`, "inspect");
          await co.submitCheck(d, u.kho01, code, { parcels: 2, items: 2, weightKg: 6 });
          for (let k = 0; k < VIEWS; k++) await co.logOrderView(d, k % 2 ? u.kho01 : u.ql01, code);
          codes.push(code);
        }
        // Boxes of PER_BOX orders, one trip a day to the partner.
        const boxes: { code: string; ext: string }[] = [];
        for (let i = 0; i < codes.length; i += PER_BOX) {
          const { code: box } = await bx.createBox(d, u.kho01, { routeId });
          for (const c of codes.slice(i, i + PER_BOX)) await bx.addToBox(d, u.kho01, box, c, 2);
          await bx.measureBox(d, u.kho01, box, { kg: 30, l: 60, w: 50, h: 40 });
          await bx.sealBox(d, u.kho01, box, { sealNo: `S-${day}-${i}`, mediaId: await photo(u.kho01, `box:${box}`, "seal_departure") });
          boxes.push({ code: box, ext: (await bx.boxDetail(d, u.kho01, box)).extCode });
        }
        const { code: trip } = await tr.createTrip(d, u.owner, { routeId, driverId: u.xegom.id, partnerId: u.doitac.id });
        const load = await ho.createHandover(d, u.kho01, { kind: "agency_trip", subjects: boxes.map((b) => `box:${b.code}`), tripCode: trip });
        for (const b of boxes) await ho.receiveItem(d, u.xegom, load.id, b.ext);
        await ho.confirmHandover(d, u.xegom, load.id, { allowMissing: false });
        const hand = await ho.createHandover(d, u.xegom, { kind: "trip_partner", subjects: boxes.map((b) => `box:${b.code}`), tripCode: trip });
        for (const [i, b] of boxes.entries()) {
          await ho.receiveItem(d, u.doitac, hand.id, b.ext, { sealNo: `S-${day}-${i * PER_BOX}`, mediaId: await photo(u.doitac, `box:${b.code}`, "seal_arrival") });
        }
        await ho.confirmHandover(d, u.doitac, hand.id, { allowMissing: false });
        for (const c of codes) {
          await pa.deliver(d, u.doitac, c, { collectedVnd: 500000, mediaId: await photo(u.doitac, `order:${c}`, "delivery") });
          await lg.recordCod(d, u.owner, { orderCode: c, stage: "remitted_to_owner", amountVnd: 500000 }, `cod1-${c}`);
          await lg.recordCod(d, u.owner, { orderCode: c, stage: "paid_to_agency", amountVnd: 500000 }, `cod2-${c}`);
          await lg.recordCod(d, u.ql01, { orderCode: c, stage: "paid_to_customer", amountVnd: 500000 }, `cod3-${c}`);
          await co.recordCustomerPayment(d, u.ql01, c, { amountVnd: 120000, method: "Tiền mặt", note: "" }, `pay-${c}`);
        }
        await tr.closeTrip(d, u.owner, trip);
        for (let i = 0; i < LOGINS; i++) await loginWithLimit(d, `${emails[i % emails.length]}@demo.test`, PW);
        await purgeMedia(d, { type: "system" }); // the nightly timer: photo retention ...
        if (process.env.LOAD_NO_HOUSEKEEPING !== "1") await housekeeping(d, { type: "system" }); // ... clearing short-lived rows
        await nextDay();
        if (process.env.LOAD_NO_HOUSEKEEPING !== "1") await compactEmbedded(d); // ... and vacuum (after the time shift, which rewrites every row)
      };

      const timeScreens = async () => {
        const old = (await d.query<{ code: string }>("select code from c_orders order by created_at limit 1")).rows[0]?.code;
        return {
          "Danh sách đơn": await median(() => co.listOrders(d, u.ql01)),
          "Tìm theo SĐT": await median(() => co.listOrders(d, u.ql01, { search: "0910000005" })),
          "Tổng quan (đếm + cảnh báo)": await median(() => Promise.all([dash.statusCounts(d, u.ql01), dash.boxStatusCounts(d, u.ql01), dash.slaAlerts(d, u.ql01), dash.notifications(d, u.ql01)])),
          "Chi tiết đơn cũ nhất": await median(() => co.orderDetail(d, u.ql01, old)),
          "Sổ thu hộ (chủ)": await median(() => lg.codBook(d, u.owner)),
          "Báo cáo 7 ngày (chủ)": await median(() => lg.periodReport(d, u.owner, new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10), new Date().toISOString().slice(0, 10))),
        };
      };

      const TABLES = ["audit_log", "c_orders", "c_media", "c_custody_moves", "c_handover_items", "c_notifications", "sessions", "c_client_ops", "c_attempts", "c_ledger_cod"];
      const snapshot = async (label: string) => {
        // The simulated clock rewrites every row once a day, which a real app never does: compact fully before
        // measuring, so the sizes are the real data and not the copies left by the time shift.
        await d.query("vacuum full");
        const dbBytes = Number((await d.query<{ s: string }>("select pg_database_size(current_database())::text as s")).rows[0].s);
        const rows: Record<string, { n: number; bytes: number }> = {};
        for (const t of TABLES) {
          const r = (await d.query<{ n: number; b: string }>(`select count(*)::int as n, pg_total_relation_size('${t}')::text as b from ${t}`)).rows[0];
          rows[t] = { n: r.n, bytes: Number(r.b) };
        }
        const m = (await d.query<{ all: string; live: string; n: number; purged: number }>(
          "select coalesce(sum(size_bytes),0)::text as all, coalesce(sum(size_bytes) filter (where purged_at is null),0)::text as live, count(*)::int as n, count(*) filter (where purged_at is not null)::int as purged from c_media",
        )).rows[0];
        return { label, dbBytes, disk: dirBytes(dataDir), rows, mediaAll: Number(m.all), mediaLive: Number(m.live), mediaN: m.n, mediaPurged: m.purged };
      };

      const base = await snapshot("Lúc đầu");
      const t0 = performance.now();
      const weeks: Awaited<ReturnType<typeof snapshot>>[] = [];
      line("Tuần | đơn | cơ sở dữ liệu | thư mục dữ liệu trên đĩa | ảnh đang giữ | ảnh đã tự xóa | ảnh tải lên (cộng dồn)");
      for (let w = 1; w <= WEEKS; w++) {
        for (let day = 0; day < 7; day++) await orderDay((w - 1) * 7 + day);
        const s = await snapshot(`Tuần ${w}`);
        weeks.push(s);
        line(`${w} | ${s.rows.c_orders.n} | ${mb(s.dbBytes)} | ${mb(s.disk)} | ${mb(s.mediaLive)} | ${s.mediaPurged} ảnh | ${mb(s.mediaAll)}`);
      }
      const last = weeks[weeks.length - 1];
      const orders = last.rows.c_orders.n;
      line(`\n(${((performance.now() - t0) / 60000).toFixed(1)} phút mô phỏng)`);

      line("\nBảng lớn nhất sau " + WEEKS + " tuần (dòng · dung lượng · trung bình mỗi đơn):");
      for (const [t, r] of Object.entries(last.rows).sort((a, b) => b[1].bytes - a[1].bytes)) {
        line(`  ${t.padEnd(18)} ${String(r.n).padStart(8)} dòng  ${mb(r.bytes).padStart(9)}  ${(r.n / orders).toFixed(1)} dòng/đơn`);
      }

      // Per order, and what a year looks like.
      const dbPerOrder = (last.dbBytes - base.dbBytes) / orders;
      const mediaPerOrder = last.mediaAll / orders;
      const keepDays = 90 + 7; // retention 90 days after delivery (+ about a week from intake to delivery)
      line("\nƯớc tính:");
      line(`  Cơ sở dữ liệu: ~${(dbPerOrder / 1024).toFixed(0)} KB mỗi đơn (gồm nhật ký, lượt xem, chuỗi người giữ hàng).`);
      line(`  Ảnh: ~${(mediaPerOrder / 1e6).toFixed(2)} MB mỗi đơn; tự xóa 90 ngày sau khi giao.`);
      for (const perDay of [30, 100, 300]) {
        const year = perDay * 365;
        line(`  ${String(perDay).padStart(3)} đơn/ngày: cơ sở dữ liệu sau 1 năm ~${gb(year * dbPerOrder)}; ảnh đang giữ ổn định ở ~${gb(perDay * keepDays * mediaPerOrder)} (không xóa thì sau 1 năm ~${gb(year * mediaPerOrder)})`);
      }

      const small = await timeScreens();

      // Multiply to a year of a busy network: copy the simulated orders (new codes) and the log until BULK orders.
      const factor = Math.max(1, Math.ceil(BULK / orders) - 1);
      const ordCols = (await d.query<{ c: string }>(
        "select column_name as c from information_schema.columns where table_schema = 'public' and table_name = 'c_orders' and column_name not in ('code','link_token_hash','sender_phone_norm') order by ordinal_position",
      )).rows.map((r) => r.c);
      const list = ordCols.join(", ");
      await d.query(
        `insert into c_orders (code, link_token_hash, sender_phone_norm, ${list})
         select upper(substr(md5(o.code || g::text), 1, 4) || '-' || substr(md5(o.code || g::text), 5, 4) || '-' || substr(md5(o.code || g::text), 9, 1)),
                md5('t' || o.code || g::text), '09' || lpad((abs(hashtext(o.code || g::text)) % 100000000)::text, 8, '0'), ${ordCols.map((c) => `o.${c}`).join(", ")}
           from c_orders o, generate_series(1, $1::int) g`, [factor],
      );
      const auditCols = (await d.query<{ c: string }>(
        "select column_name as c from information_schema.columns where table_schema = 'public' and table_name = 'audit_log' and column_default is null order by ordinal_position",
      )).rows.map((r) => r.c).join(", ");
      await d.query(`insert into audit_log (${auditCols}) select ${auditCols} from audit_log, generate_series(1, $1::int)`, [factor]);
      await d.query("analyze");
      const bigOrders = (await d.query<{ n: number }>("select count(*)::int as n from c_orders")).rows[0].n;
      const bigLog = (await d.query<{ n: number }>("select count(*)::int as n from audit_log")).rows[0].n;
      const big = await timeScreens();

      line(`\nTốc độ các màn hình chính (ms, trung vị 5 lần) — sau ${WEEKS} tuần (${orders} đơn) và khi dữ liệu nhân lên ${bigOrders.toLocaleString("vi-VN")} đơn, ${bigLog.toLocaleString("vi-VN")} dòng nhật ký:`);
      for (const k of Object.keys(small)) {
        const a = small[k as keyof typeof small], b = big[k as keyof typeof big];
        line(`  ${k.padEnd(28)} ${a.toFixed(0).padStart(6)}  →  ${b.toFixed(0).padStart(6)}${b > 1000 ? "   ← CHẬM" : ""}`);
      }
      line(`  Cơ sở dữ liệu khi nhân lên: ${mb(Number((await d.query<{ s: string }>("select pg_database_size(current_database())::text as s")).rows[0].s))}`);

      // Sanity: the simulation really ran the whole way.
      expect(last.rows.c_orders.n).toBe(WEEKS * 7 * ORDERS);
      expect(Number((await d.query<{ n: number }>("select count(*)::int as n from c_orders where status = 'delivered'")).rows[0].n)).toBeGreaterThanOrEqual(WEEKS * 7 * ORDERS);
    } finally {
      await db?.close().catch(() => {});
      rmSync(dir, { recursive: true, force: true });
    }
  }, 4 * 3600_000);
});
