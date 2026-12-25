// @vitest-environment node
import { vnToday } from "@/lib/format";
import { describe, expect, test } from "vitest";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, closeSync, existsSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { openDatabase, type Db } from "@/server/db";
import { login } from "@/server/auth";
import type { Actor, StaffActor } from "@/server/audit";
import { setClock } from "@/server/clock";
import { cMediaPath, mediaType } from "@/server/mediaStore";
import { loginWithLimit } from "@/server/c/accounts";
import * as alerts from "@/server/c/alerts";
import * as bx from "@/server/c/boxes";
import * as co from "@/server/c/orders";
import * as dash from "@/server/c/dashboard";
import * as ho from "@/server/c/handover";
import * as lg from "@/server/c/ledger";
import * as md from "@/server/c/media";
import * as pa from "@/server/c/partner";
import * as tr from "@/server/c/trips";
import { compactEmbedded, housekeeping, purgeMedia } from "@/server/c/retention";
import { qualityPreset, type VideoQuality } from "@/components/media/quality";

// Load + growth simulation (21/11/2026): 100 staff accounts across 5 agencies, 30 repeat customers (the same 30
// sender phones), 100 orders a day for 30 days. Every order goes the real service path the screens use:
// draft -> customer declares (2 photos ~460 KB) -> quote -> confirm -> driver pickup -> handover to the agency ->
// check with inspection photo -> box with one packing VIDEO per order -> measure -> seal (photo) -> trip ->
// partner receives (arrival photo) -> deliver (photo) -> COD hops on 40% of orders -> customer fee payment.
// Nightly: 100 sign-ins, SLA sweep, media purge, housekeeping, clock moves one day back, compactEmbedded.
//
// Files are written for real (fake bytes of the right size) to a temp MEDIA_DIR so that the purge really
// deletes them. Videos are sparse files (no real disk used on Windows/Linux); photos are size-allocated.
// Video size per preset from src/components/media/quality.ts: bitrate x a 30-90 s clip (720p adds 64 kbps
// audio); 10% of videos are picked from the phone gallery instead (1080p ~17 Mbps, 30-60 s, uploaded raw).
//
//   LOAD=1 npx vitest run --config vitest.load.mts tests/load/sim-100u-30c.test.ts
//   LOAD_DAYS=30 LOAD_ORDERS=100 LOAD_REPS=20 (defaults)
// Report: .claude/load-100u.txt (+ .claude/load-100u.json)

const DAYS = Number(process.env.LOAD_DAYS ?? 30);
const ORDERS = Number(process.env.LOAD_ORDERS ?? 100); // per day, all agencies
const REPS = Number(process.env.LOAD_REPS ?? 20); // timings per screen per day (p95 of these)
const AGENCIES = ["01", "02", "03", "04", "05"];
const MANAGERS = 2, STAFF = 12, DRIVERS = 6; // per agency -> 20 x 5 = 100 accounts
const CUSTOMERS = 30;
const PER_BOX = 5;
const VIEWS = 4;
const PHOTO = 460_000;
const GALLERY_SHARE = 0.1;
const GALLERY_BPS = 17_000_000;
const COD_SHARE = 0.4;
// Agency -> recording preset (01, 02, 05 keep the app default "smart"; 03 switched to 480p; 04 to 720p).
const AGENCY_PRESET: Record<string, VideoQuality> = { "01": "smart", "02": "smart", "03": "480p", "04": "720p", "05": "smart" };
const PW = "load-100u-password-123";
const REPORT = process.env.LOAD_REPORT ?? ".claude/load-100u.txt";
const line = (s = "") => appendFileSync(REPORT, `${s}\n`);
const mb = (b: number) => `${(b / 1048576).toFixed(1)} MB`;
const gb = (b: number) => `${(b / 1073741824).toFixed(2)} GB`;

// Deterministic pseudo-random (mulberry32) so runs are comparable.
let seed = 20261121;
function rnd() {
  seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function dirBytes(dir: string): number {
  if (!existsSync(dir)) return 0;
  let t = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    t += e.isDirectory() ? dirBytes(p) : statSync(p).size;
  }
  return t;
}
function dirFiles(dir: string): number {
  if (!existsSync(dir)) return 0;
  let t = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) t += e.isDirectory() ? dirFiles(join(dir, e.name)) : 1;
  return t;
}

let sparseOk = process.platform !== "win32"; // Linux/macOS truncate is sparse already
function writeFake(path: string, size: number, sparse: boolean) {
  mkdirSync(dirname(path), { recursive: true });
  if (sparse && process.platform === "win32") {
    writeFileSync(path, "");
    try { execFileSync("fsutil", ["sparse", "setflag", path], { stdio: "ignore" }); sparseOk = true; } catch { /* allocated instead */ }
  }
  const fd = openSync(path, sparse ? "r+" : "w");
  ftruncateSync(fd, size);
  closeSync(fd);
}

function pctl(arr: number[], p: number) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
}

// Size of one packing video.
function videoBytes(preset: VideoQuality, fromGallery: boolean) {
  if (fromGallery) return Math.round((GALLERY_BPS * (30 + rnd() * 30)) / 8);
  const p = qualityPreset(preset);
  const bps = p.bps + (p.audio ? 64_000 : 0);
  return Math.round((bps * (30 + rnd() * 60)) / 8);
}

describe.runIf(process.env.LOAD === "1")("100 nhân viên · 30 khách quen · 100 đơn/ngày · 30 ngày (có video đóng gói)", () => {
  test("tăng trưởng cơ sở dữ liệu + kho ảnh/video và tốc độ màn hình theo ngày", async () => {
    mkdirSync(".claude", { recursive: true });
    const dir = mkdtempSync(join(".claude", "load-100u-"));
    const dataDir = join(dir, "pg");
    const mediaDir = join(dir, "media");
    mkdirSync(mediaDir, { recursive: true });
    const oldMediaDir = process.env.MEDIA_DIR;
    process.env.MEDIA_DIR = mediaDir;
    writeFileSync(REPORT, `Mô phỏng ${DAYS} ngày · ${ORDERS} đơn/ngày · ${AGENCIES.length} đại lý · ${AGENCIES.length * (MANAGERS + STAFF + DRIVERS)} tài khoản nhân viên · ${CUSTOMERS} khách quen\n`
      + `Ảnh ${PHOTO / 1000} KB · video đóng gói 1/đơn · preset theo đại lý ${JSON.stringify(AGENCY_PRESET)} · ${GALLERY_SHARE * 100}% video chọn từ thư viện (1080p ${GALLERY_BPS / 1e6} Mbps, 30-60 s)\n${new Date().toISOString()}\n\n`);
    let db: Db | null = null;
    const t0 = performance.now();
    try {
      db = await openDatabase(dataDir, { SEED_DEMO_PASSWORD: PW });
      if (!db.pglite) throw new Error("Mô phỏng chỉ chạy trên cơ sở dữ liệu nhúng (cần dời giờ toàn bộ dữ liệu).");
      const d = db;
      const owner = (await login(d, "owner@demo.test", PW)).user;
      const xegom = (await login(d, "xegom@demo.test", PW)).user;
      const doitac = (await login(d, "doitac@demo.test", PW)).user;
      const routeId = (await dash.listRoutes(d)).find((r) => !r.international)!.id;

      // ---------------------------------------------------------------- 100 accounts
      for (const code of AGENCIES) {
        if (!(await d.query("select 1 from agencies where code = $1", [code])).rows.length) await dash.createAgency(d, owner, { code, name: `Đại lý ${code}` });
      }
      const agencyId = new Map((await dash.listAgencies(d)).map((a) => [a.code, a.id]));
      type Crew = { managers: StaffActor[]; staff: StaffActor[]; drivers: StaffActor[] };
      const crew: Record<string, Crew> = {};
      const emails: string[] = [];
      for (const code of AGENCIES) {
        const c: Crew = { managers: [], staff: [], drivers: [] };
        for (const [role, count, key] of [["manager", MANAGERS, "managers"], ["staff", STAFF, "staff"], ["driver", DRIVERS, "drivers"]] as const) {
          for (let i = 1; i <= count; i++) {
            const email = `sim-${role}-${code}-${i}@load.test`;
            await dash.createAccount(d, owner, { email, name: `${role} ${code}-${i}`, role, agencyId: agencyId.get(code)!, password: PW });
            c[key].push((await login(d, email, PW)).user);
            emails.push(email);
          }
        }
        crew[code] = c;
      }
      const phones = Array.from({ length: CUSTOMERS }, (_, i) => `09${String(12_000_000 + i * 7919).padStart(8, "0")}`);

      // ---------------------------------------------------------------- media (DB row + real file)
      const media = { photoBytes: 0, photoN: 0, videoBytes: 0, videoN: 0, galleryN: 0, galleryBytes: 0, perPreset: {} as Record<string, { n: number; bytes: number }> };
      const put = async (actor: Actor, owner: string, purpose: md.Purpose, kind: "photo" | "video", mime: string, size: number) => {
        const id = randomUUID();
        await md.recordMedia(d, actor, { id, owner, purpose, kind, fileName: kind === "photo" ? "p.jpg" : "v", mime, sizeBytes: size });
        writeFake(cMediaPath(owner, id, mediaType(mime)!.ext), size, kind === "video");
        return id;
      };
      const photo = async (actor: Actor, owner: string, purpose: md.Purpose) => {
        media.photoBytes += PHOTO; media.photoN++;
        return put(actor, owner, purpose, "photo", "image/jpeg", PHOTO);
      };
      const packVideo = async (actor: StaffActor, box: string, preset: VideoQuality) => {
        const gallery = rnd() < GALLERY_SHARE;
        const size = videoBytes(preset, gallery);
        media.videoBytes += size; media.videoN++;
        if (gallery) { media.galleryN++; media.galleryBytes += size; } else {
          const p = (media.perPreset[preset] ??= { n: 0, bytes: 0 });
          p.n++; p.bytes += size;
        }
        // Recorded in the app: webm (Android Chrome); gallery: mp4 from the phone camera.
        return put(actor, `box:${box}`, "pack", "video", gallery ? "video/mp4" : "video/webm", size);
      };

      // ---------------------------------------------------------------- action timings
      const act: Record<string, number[]> = {};
      const T = async <R,>(k: string, f: () => Promise<R>): Promise<R> => {
        const s = performance.now();
        const r = await f();
        (act[k] ??= []).push(performance.now() - s);
        return r;
      };

      // ---------------------------------------------------------------- the clock (shift every row back a day)
      const tsCols = (await d.query<{ t: string; c: string }>(
        `select table_name as t, column_name as c from information_schema.columns
          where table_schema = 'public' and data_type in ('timestamp with time zone', 'timestamp without time zone', 'date')`,
      )).rows;
      const byTable = new Map<string, string[]>();
      for (const r of tsCols) byTable.set(r.t, [...(byTable.get(r.t) ?? []), r.c]);
      async function nextDay() {
        await d.query("set session_replication_role = replica");
        for (const [t, cols] of byTable) await d.query(`update ${t} set ${cols.map((c) => `${c} = ${c} - interval '1 day'`).join(", ")}`);
        await d.query("set session_replication_role = origin");
      }

      // ---------------------------------------------------------------- one day of work
      let codExpected = 0;
      const agencyDay = async (day: number, ag: string, count: number, startIdx: number) => {
        const c = crew[ag];
        const mgr = c.managers[day % MANAGERS];
        const drv = c.drivers[day % DRIVERS];
        const groups = Math.ceil(count / PER_BOX);
        const staffOf = (i: number) => c.staff[(day * groups + Math.floor(i / PER_BOX)) % STAFF];
        const orders: { code: string; cod: number; staff: StaffActor }[] = [];
        for (let i = 0; i < count; i++) {
          const S = staffOf(i);
          const cod = rnd() < COD_SHARE ? 100_000 * (3 + Math.floor(rnd() * 13)) : 0;
          const phone = phones[(startIdx + i + day * 7) % CUSTOMERS];
          const { code, token } = await T("tạo đơn", () => co.createDraft(d, mgr, { senderPhone: phone, routeId }));
          await T("khách khai", () => co.declare(d, token, {
            senderName: `Khách quen ${phone.slice(-4)}`, senderAddress: "12 Phố Huế, Hà Nội", receiverName: "Trần Thị Nhận", receiverPhone: "0909123456",
            receiverProvince: "TP. Hồ Chí Minh", receiverAddress: "34 Lê Lợi, Quận 1", deliveryMode: "door", payer: "receiver", codVnd: cod,
            parcels: 2, weightKg: 6, items: [{ name: "Áo khoác", qty: 2 }], noProhibited: true, policyAccepted: true,
          }));
          const cust = { type: "customer" as const, orderCode: code, method: "link" };
          await T("ảnh khai", () => photo(cust as Actor, `order:${code}`, "declare"));
          await T("ảnh khai", () => photo(cust as Actor, `order:${code}`, "declare"));
          await T("báo giá", () => co.quoteOrder(d, mgr, code, { feeVnd: 120000 }));
          await co.confirmQuote(d, token, { termsAccepted: true, feeVnd: 120000 });
          const v = (await co.customerView(d, token))!;
          await T("tài xế lấy", () => ho.pickup(d, drv, code, v.pickupPayload!.split(":")[2], v.parcels));
          const h = await ho.createHandover(d, drv, { kind: "driver_agency", subjects: v.parcels.map((p) => `parcel:${p}`) });
          for (const p of v.parcels) await T("quét nhận kiện", () => ho.receiveItem(d, S, h.id, p));
          await T("xác nhận bàn giao", () => ho.confirmHandover(d, S, h.id, { allowMissing: false }));
          await co.startCheck(d, S, code);
          await T("ảnh kiểm", () => photo(S, `order:${code}`, "inspect"));
          await T("lưu kiểm", () => co.submitCheck(d, S, code, { parcels: 2, items: 2, weightKg: 6 }));
          for (let k = 0; k < VIEWS; k++) await co.logOrderView(d, k % 2 ? S : mgr, code);
          orders.push({ code, cod, staff: S });
        }
        const boxes: { code: string; ext: string; seal: string }[] = [];
        for (let i = 0; i < orders.length; i += PER_BOX) {
          const S = orders[i].staff;
          const { code: box } = await T("tạo thùng", () => bx.createBox(d, S, { routeId }));
          for (const o of orders.slice(i, i + PER_BOX)) {
            await T("video đóng gói", () => packVideo(S, box, AGENCY_PRESET[ag]));
            await T("cho vào thùng", () => bx.addToBox(d, S, box, o.code, 2));
          }
          await bx.measureBox(d, S, box, { kg: 30, l: 60, w: 50, h: 40 });
          const seal = `S-${ag}-${day}-${i}`;
          const sealPic = await T("ảnh niêm phong", () => photo(S, `box:${box}`, "seal_departure"));
          await T("niêm phong", () => bx.sealBox(d, S, box, { sealNo: seal, mediaId: sealPic }));
          boxes.push({ code: box, ext: (await bx.boxDetail(d, S, box)).extCode, seal });
        }
        const { code: trip } = await tr.createTrip(d, owner, { routeId, driverId: xegom.id, partnerId: doitac.id });
        const load = await T("bàn giao lên xe", () => ho.createHandover(d, mgr, { kind: "agency_trip", subjects: boxes.map((b) => `box:${b.code}`), tripCode: trip }));
        for (const b of boxes) await ho.receiveItem(d, xegom, load.id, b.ext);
        await ho.confirmHandover(d, xegom, load.id, { allowMissing: false });
        const hand = await ho.createHandover(d, xegom, { kind: "trip_partner", subjects: boxes.map((b) => `box:${b.code}`), tripCode: trip });
        for (const b of boxes) {
          const pic = await photo(doitac, `box:${b.code}`, "seal_arrival");
          await T("đối tác nhận thùng", () => ho.receiveItem(d, doitac, hand.id, b.ext, { sealNo: b.seal, mediaId: pic }));
        }
        await ho.confirmHandover(d, doitac, hand.id, { allowMissing: false });
        for (const o of orders) {
          const pic = await T("ảnh giao", () => photo(doitac, `order:${o.code}`, "delivery"));
          await T("giao hàng", () => pa.deliver(d, doitac, o.code, { collectedVnd: o.cod, mediaId: pic }));
          if (o.cod > 0) {
            codExpected += o.cod;
            await T("sổ thu hộ", () => lg.recordCod(d, owner, { orderCode: o.code, stage: "remitted_to_owner", amountVnd: o.cod }, `cod1-${o.code}`));
            await T("sổ thu hộ", () => lg.recordCod(d, owner, { orderCode: o.code, stage: "paid_to_agency", amountVnd: o.cod }, `cod2-${o.code}`));
            await T("sổ thu hộ", () => lg.recordCod(d, mgr, { orderCode: o.code, stage: "paid_to_customer", amountVnd: o.cod }, `cod3-${o.code}`));
          }
          await T("thu cước", () => co.recordCustomerPayment(d, mgr, o.code, { amountVnd: 120000, method: "Tiền mặt", note: "" }, `pay-${o.code}`));
        }
        await tr.closeTrip(d, owner, trip);
        return orders.map((o) => o.code);
      };

      // ---------------------------------------------------------------- the screens (p95 of REPS runs)
      const mgr01 = crew["01"].managers[0];
      const staff01 = crew["01"].staff[0];
      const timeScreens = async (day: number) => {
        const codes = (await d.query<{ code: string }>("select code from c_orders where agency_id = $1 order by created_at", [agencyId.get("01")])).rows.map((r) => r.code);
        const today = vnToday();
        const weekAgo = new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10);
        const screens: Record<string, () => Promise<unknown>> = {
          "Danh sách đơn (quản lý)": () => co.listOrders(d, mgr01),
          "Danh sách đơn (nhân viên)": () => co.listOrders(d, staff01),
          "Tìm theo SĐT (chủ)": () => co.listOrders(d, owner, { search: phones[day % CUSTOMERS] }),
          "Tổng quan": () => Promise.all([dash.statusCounts(d, mgr01), dash.boxStatusCounts(d, mgr01), dash.slaAlerts(d, mgr01), dash.notifications(d, mgr01)]),
          "Chi tiết đơn": () => co.orderDetail(d, mgr01, codes[Math.floor(rnd() * codes.length)]),
          "Sổ thu hộ (chủ)": () => lg.codBook(d, owner),
          "Báo cáo 7 ngày (chủ)": () => lg.periodReport(d, owner, weekAgo, today),
        };
        const out: Record<string, { p50: number; p95: number }> = {};
        for (const [k, f] of Object.entries(screens)) {
          await f(); // warm
          const ms: number[] = [];
          for (let i = 0; i < REPS; i++) { const s = performance.now(); await f(); ms.push(performance.now() - s); }
          out[k] = { p50: pctl(ms, 50), p95: pctl(ms, 95) };
        }
        return out;
      };

      const TABLES = ["audit_log", "c_orders", "c_parcels", "c_media", "c_custody_moves", "c_handover_items", "c_notifications", "sessions", "c_client_ops", "c_ledger_cod", "c_customers"];
      const counts = async () => {
        const rows: Record<string, { n: number; bytes: number }> = {};
        for (const t of TABLES) {
          const r = (await d.query<{ n: number; b: string }>(`select count(*)::int as n, pg_total_relation_size('${t}')::text as b from ${t}`)).rows[0];
          rows[t] = { n: r.n, bytes: Number(r.b) };
        }
        return rows;
      };
      const dbSize = async () => Number((await d.query<{ s: string }>("select pg_database_size(current_database())::text as s")).rows[0].s);

      await d.query("vacuum full");
      await compactEmbedded(d);
      const base = { db: await dbSize(), disk: dirBytes(dataDir) };
      line(`Lúc đầu: cơ sở dữ liệu ${mb(base.db)} · thư mục dữ liệu ${mb(base.disk)}`);
      line(`\nNgày | đơn (cộng dồn) | CSDL | thư mục CSDL | (thực, sau vacuum full) | media trên đĩa | tệp | audit_log | c_media | sessions | phút | p95 ms: DS đơn QL · DS NV · tìm SĐT · tổng quan · chi tiết · sổ thu hộ · báo cáo`);
      type Day = { day: number; orders: number; db: number; disk: number; real: number | null; realDb: number | null; mediaDisk: number; files: number; rows: Record<string, { n: number; bytes: number }>; screens: Record<string, { p50: number; p95: number }>; min: number };
      const days: Day[] = [];
      const perAgency = Math.floor(ORDERS / AGENCIES.length);
      for (let day = 1; day <= DAYS; day++) {
        const ts = performance.now();
        let idx = 0;
        for (const [ai, ag] of AGENCIES.entries()) {
          const n = ai === AGENCIES.length - 1 ? ORDERS - perAgency * (AGENCIES.length - 1) : perAgency;
          await agencyDay(day, ag, n, idx);
          idx += n;
        }
        const screens = await timeScreens(day);
        // Night: every account signs in once, SLA sweep, photo/video retention, housekeeping, clock, vacuum.
        for (const e of emails) await T("đăng nhập", () => loginWithLimit(d, e, PW));
        await T("quét SLA", () => alerts.runSlaSweep(d));
        await T("dọn tệp hết hạn", () => purgeMedia(d, { type: "system" }));
        await T("dọn dòng tạm", () => housekeeping(d, { type: "system" }));
        await nextDay();
        await T("compactEmbedded", () => compactEmbedded(d));
        let real: number | null = null;
        let realDb: number | null = null;
        const rows = await counts();
        const dbNow = await dbSize();
        const diskNow = dirBytes(dataDir);
        if (day % 10 === 0 || day === DAYS) {
          // The simulated clock rewrites every row once a day (a real app never does): compact fully to see the real size.
          await d.query("vacuum full");
          await d.query("checkpoint");
          real = dirBytes(dataDir);
          realDb = await dbSize();
        }
        const s: Day = { day, orders: rows.c_orders.n, db: dbNow, disk: diskNow, real, realDb, mediaDisk: dirBytes(mediaDir), files: dirFiles(mediaDir), rows, screens, min: (performance.now() - ts) / 60000 };
        days.push(s);
        const p = (k: string) => screens[k].p95.toFixed(0);
        line(`${day} | ${s.orders} | ${mb(s.db)} | ${mb(s.disk)} | ${real === null ? "-" : `${mb(realDb!)} / thư mục ${mb(real)}`} | ${gb(s.mediaDisk)} | ${s.files} | ${rows.audit_log.n} | ${rows.c_media.n} | ${rows.sessions.n} | ${s.min.toFixed(1)} | `
          + `${p("Danh sách đơn (quản lý)")} · ${p("Danh sách đơn (nhân viên)")} · ${p("Tìm theo SĐT (chủ)")} · ${p("Tổng quan")} · ${p("Chi tiết đơn")} · ${p("Sổ thu hộ (chủ)")} · ${p("Báo cáo 7 ngày (chủ)")}`);
      }
      const last = days[days.length - 1];
      const orders = last.orders;
      line(`\n(${((performance.now() - t0) / 60000).toFixed(1)} phút mô phỏng · tệp thưa (sparse) cho video: ${sparseOk ? "có" : "không"})`);

      line(`\nBảng sau ${DAYS} ngày (dòng · dung lượng · dòng/đơn):`);
      for (const [t, r] of Object.entries(last.rows).sort((a, b) => b[1].bytes - a[1].bytes)) {
        line(`  ${t.padEnd(18)} ${String(r.n).padStart(8)}  ${mb(r.bytes).padStart(9)}  ${(r.n / orders).toFixed(2)}`);
      }

      line(`\nThao tác (ms) · p50 · p95 · max · số lần:`);
      for (const [k, ms] of Object.entries(act)) {
        line(`  ${k.padEnd(20)} ${pctl(ms, 50).toFixed(1).padStart(7)} ${pctl(ms, 95).toFixed(1).padStart(7)} ${Math.max(...ms).toFixed(0).padStart(6)} ${String(ms.length).padStart(6)}`);
      }

      line(`\nMàn hình ngày 1 → ngày ${DAYS} (p95 ms):`);
      for (const k of Object.keys(last.screens)) line(`  ${k.padEnd(28)} ${days[0].screens[k].p95.toFixed(1).padStart(7)} → ${last.screens[k].p95.toFixed(1).padStart(7)}${last.screens[k].p95 > 500 ? "   ← CHẬM" : ""}`);

      // ---------------------------------------------------------------- media totals and the purge check
      const mediaRow = (await d.query<{ photo: string; video: string; pn: number; vn: number }>(
        "select coalesce(sum(size_bytes) filter (where kind='photo'),0)::text as photo, coalesce(sum(size_bytes) filter (where kind='video'),0)::text as video, count(*) filter (where kind='photo')::int as pn, count(*) filter (where kind='video')::int as vn from c_media",
      )).rows[0];
      line(`\nMedia sau ${DAYS} ngày: ảnh ${mediaRow.pn} tệp ${gb(Number(mediaRow.photo))} · video ${mediaRow.vn} tệp ${gb(Number(mediaRow.video))} (thư viện ${media.galleryN} tệp ${gb(media.galleryBytes)} = ${(100 * media.galleryBytes / media.videoBytes).toFixed(0)}% dung lượng video)`);
      for (const [k, p] of Object.entries(media.perPreset)) line(`  quay trong app ${k.padEnd(5)}: ${p.n} video · trung bình ${(p.bytes / p.n / 1e6).toFixed(2)} MB`);
      line(`  thư viện 1080p : ${media.galleryN} video · trung bình ${(media.galleryBytes / Math.max(1, media.galleryN) / 1e6).toFixed(2)} MB`);

      // Fast-forward the clock so the first day's deliveries (DAYS days old now) are 90.5 days old -> exactly day 1 is due.
      const ff = 90.5 - DAYS;
      const before = { bytes: dirBytes(mediaDir), files: dirFiles(mediaDir) };
      setClock(() => new Date(Date.now() + ff * 864e5));
      let purged: Awaited<ReturnType<typeof purgeMedia>>;
      try { purged = await purgeMedia(d, { type: "system" }); } finally { setClock(null); }
      const after = { bytes: dirBytes(mediaDir), files: dirFiles(mediaDir) };
      const stale = (await d.query<{ id: string; owner: string; mime: string }>("select id, owner, mime from c_media where purged_at is not null")).rows
        .filter((m) => existsSync(cMediaPath(m.owner, m.id, mediaType(m.mime)!.ext))).length;
      line(`\nKiểm tra tự xóa (đồng hồ +${ff} ngày → ngày 1 quá 90 ngày): ${purged.files} tệp ${gb(purged.bytes)} đã đánh dấu; trên đĩa giảm ${before.files - after.files} tệp ${gb(before.bytes - after.bytes)}; tệp đã đánh dấu mà còn trên đĩa: ${stale}`);

      // ---------------------------------------------------------------- per order and a year
      const dbPerOrder = (last.realDb! - base.db) / orders;
      const photoPerOrder = Number(mediaRow.photo) / orders;
      const galleryAvg = media.galleryBytes / Math.max(1, media.galleryN);
      const presetAvg = (q: VideoQuality) => { const p = qualityPreset(q); return ((p.bps + (p.audio ? 64_000 : 0)) * 60) / 8; }; // 60 s mean clip
      const perDay = ORDERS;
      const keep = 90 + 1; // retention after delivery + intake-to-delivery (same day here)
      const year = perDay * 365;
      line(`\nMỗi đơn: CSDL ~${(dbPerOrder / 1024).toFixed(0)} KB (thực) · ảnh ${(photoPerOrder / 1e6).toFixed(2)} MB · video trung bình (hỗn hợp đã chạy) ${(media.videoBytes / media.videoN / 1e6).toFixed(2)} MB`);
      line(`\nDự báo 1 năm, ${perDay} đơn/ngày, giữ tệp 90 ngày sau giao (ổn định sau ~3 tháng):`);
      line(`  CSDL sau 1 năm: ~${gb(year * dbPerOrder)} (không tự xóa; nhật ký, sổ tiền, chuỗi giữ hàng giữ mãi)`);
      line(`  Ảnh đang giữ: ~${gb(perDay * keep * photoPerOrder)} (không xóa: ${gb(year * photoPerOrder)}/năm)`);
      const proj: Record<string, { keepNoGallery: number; keepWithGallery: number; yearWithGallery: number }> = {};
      for (const q of ["smart", "480p", "720p"] as VideoQuality[]) {
        const v0 = presetAvg(q);
        const v1 = (1 - GALLERY_SHARE) * v0 + GALLERY_SHARE * galleryAvg;
        proj[q] = { keepNoGallery: perDay * keep * v0, keepWithGallery: perDay * keep * v1, yearWithGallery: year * v1 };
        line(`  Video ${q.padEnd(5)}: ${(v0 / 1e6).toFixed(2)} MB/clip · giữ 90 ngày ${gb(proj[q].keepNoGallery)} (chặn thư viện) | ${gb(proj[q].keepWithGallery)} (10% từ thư viện) · không xóa 1 năm ${gb(proj[q].yearWithGallery)}`);
      }

      writeFileSync(REPORT.replace(/\.txt$/, ".json"), JSON.stringify({
        config: { DAYS, ORDERS, AGENCIES, accounts: emails.length, CUSTOMERS, PHOTO, GALLERY_SHARE, AGENCY_PRESET },
        base, days: days.map((x) => ({ ...x, rows: Object.fromEntries(Object.entries(x.rows).map(([k, v]) => [k, v.n])) })),
        actions: Object.fromEntries(Object.entries(act).map(([k, ms]) => [k, { p50: pctl(ms, 50), p95: pctl(ms, 95), max: Math.max(...ms), n: ms.length }])),
        media: { ...media, dbPhotoBytes: Number(mediaRow.photo), dbVideoBytes: Number(mediaRow.video) },
        purge: { purged, before, after, stale }, perOrder: { dbPerOrder, photoPerOrder, galleryAvg }, proj,
        codExpected, minutes: (performance.now() - t0) / 60000,
      }, null, 2));

      // Sanity: the whole path really ran, money adds up, the purge removed the files it marked.
      expect(orders).toBe(DAYS * ORDERS);
      expect((await d.query<{ n: number }>("select count(*)::int as n from c_orders where status = 'delivered'")).rows[0].n).toBe(DAYS * ORDERS);
      const distinctPhones = (await d.query<{ n: number }>("select count(distinct sender_phone_norm)::int as n from c_orders")).rows[0].n;
      expect(distinctPhones).toBeLessThanOrEqual(CUSTOMERS);
      if (DAYS * ORDERS >= 3 * CUSTOMERS) expect(distinctPhones).toBe(CUSTOMERS);
      expect((await d.query<{ n: number }>("select count(*)::int as n from c_customers")).rows[0].n).toBe(distinctPhones); // repeat customers are one profile each
      const paid = Number((await d.query<{ s: string }>("select coalesce(sum(amount_vnd),0)::text as s from c_ledger_cod where stage = 'paid_to_customer'")).rows[0].s);
      expect(paid).toBe(codExpected);
      expect(stale).toBe(0);
      if (DAYS >= 2) expect(purged.files).toBeGreaterThan(0);
    } finally {
      setClock(null);
      if (oldMediaDir === undefined) delete process.env.MEDIA_DIR; else process.env.MEDIA_DIR = oldMediaDir;
      await db?.close().catch(() => {});
      rmSync(dir, { recursive: true, force: true });
    }
  }, 6 * 3600_000);
});
