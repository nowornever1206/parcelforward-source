// @vitest-environment node
import { describe, expect, test } from "vitest";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "@/server/db";
import { login } from "@/server/auth";
import { createAccount } from "@/server/c/dashboard";
import { loginWithLimit } from "@/server/c/accounts";
import * as co from "@/server/c/orders";
import * as dash from "@/server/c/dashboard";

// Load check (security review 20/11/2026): 100 users hitting the app at the same time, repeatedly.
// Sign-in is the heaviest normal request (scrypt on the password + a session row), and the dashboard is
// the page everyone opens right after. Run with:
//   LOAD=1 npx vitest run tests/load/login-100.test.ts --no-file-parallelism
// Numbers are this machine's CPU with the embedded database, not the VPS: what they show is whether the
// app stays correct under pressure and where the time goes.

const PW = "mat-khau-thu-tai-2026";
const ROUNDS = Number(process.env.LOAD_ROUNDS ?? 3);
const USERS = Number(process.env.LOAD_USERS ?? 100);
const pct = (xs: number[], p: number) => xs[Math.min(xs.length - 1, Math.floor((xs.length * p) / 100))];
// Vitest hides console output of passing tests, so the measurements go to a file as well.
const REPORT = process.env.LOAD_REPORT ?? ".claude/load-report.txt";
const line = (s: string) => { appendFileSync(REPORT, `${s}\n`); };

describe.runIf(process.env.LOAD === "1")("100 người dùng cùng lúc", () => {
  writeFileSync(REPORT, `Đo tải ${new Date().toISOString()} · ${USERS} người · ${ROUNDS} lượt

`);
  test("100 lần đăng nhập đồng thời, lặp lại: không lỗi, không phiên bị mất", async () => {
    const dir = mkdtempSync(join(tmpdir(), "load-login-"));
    try {
      const db = await openDatabase(join(dir, "pg"), { SEED_DEMO_PASSWORD: PW });
      const owner = (await login(db, "owner@demo.test", PW)).user;
      const agency = Number((await db.query<{ id: number }>("select id from agencies order by id limit 1")).rows[0].id);

      const emails: string[] = [];
      for (let i = 0; i < USERS; i++) {
        const email = `tai${String(i).padStart(3, "0")}@demo.test`;
        await createAccount(db, owner, { email, name: `Nhân viên ${i}`, role: "staff", agencyId: agency, password: PW });
        emails.push(email);
      }

      const all: number[] = [];
      let failures = 0;
      let firstError = "";
      for (let round = 1; round <= ROUNDS; round++) {
        const t0 = performance.now();
        const times = await Promise.all(emails.map(async (email) => {
          const s = performance.now();
          try {
            await loginWithLimit(db, email, PW);
          } catch (err) {
            failures++;
            if (!firstError) firstError = err instanceof Error ? err.message : String(err);
          }
          return performance.now() - s;
        }));
        const wall = performance.now() - t0;
        const ms = times.sort((a, b) => a - b);
        all.push(...ms);
        line(`Lượt ${round}: ${USERS} lần đăng nhập cùng lúc trong ${(wall / 1000).toFixed(1)}s · ${(USERS / (wall / 1000)).toFixed(1)} lần/giây · một lần: nhanh nhất ${ms[0].toFixed(0)}ms, giữa ${pct(ms, 50).toFixed(0)}ms, chậm nhất ${ms[ms.length - 1].toFixed(0)}ms`);
      }

      const sorted = all.sort((a, b) => a - b);
      const sessions = (await db.query<{ n: number }>("select count(*)::int as n from sessions")).rows[0].n;
      line(`\nTổng ${ROUNDS * USERS} lần đăng nhập · lỗi: ${failures}${firstError ? ` (${firstError})` : ""} · phiên trong cơ sở dữ liệu: ${sessions}`);
      line(`Một lần đăng nhập: giữa ${pct(sorted, 50).toFixed(0)}ms · 95% dưới ${pct(sorted, 95).toFixed(0)}ms · chậm nhất ${sorted[sorted.length - 1].toFixed(0)}ms`);

      expect(failures).toBe(0);
      expect(sessions).toBe(ROUNDS * USERS + 1); // every sign-in got its own session (+1: the owner above)
      await db.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 900_000);

  test("100 nhân viên cùng mở trang Tổng quan và cùng tạo đơn: không trùng mã đơn", async () => {
    const dir = mkdtempSync(join(tmpdir(), "load-dash-"));
    try {
      const db = await openDatabase(join(dir, "pg"), { SEED_DEMO_PASSWORD: PW });
      const ql = (await login(db, "ql01@demo.test", PW)).user;
      const route = Number((await dash.listRoutes(db)).find((r) => !r.international)!.id);

      // 100 order codes handed out at the same moment: the code generator must not collide.
      const t0 = performance.now();
      const made = await Promise.all(Array.from({ length: USERS }, (_, i) =>
        co.createDraft(db, ql, { senderPhone: `09${String(10000000 + i)}`, routeId: route })));
      const wallCreate = performance.now() - t0;
      const codes = new Set(made.map((m) => m.code));
      expect(codes.size).toBe(USERS);

      // What the Tổng quan page really loads for each viewer.
      const t1 = performance.now();
      const views = await Promise.all(Array.from({ length: USERS }, () => Promise.all([
        dash.statusCounts(db, ql), dash.boxStatusCounts(db, ql), dash.notifications(db, ql), dash.slaAlerts(db, ql),
      ])));
      const wallDash = performance.now() - t1;
      expect(views.every((v) => v.every((part) => part !== null && part !== undefined))).toBe(true);
      line(`${USERS} đơn tạo cùng lúc: ${(wallCreate / 1000).toFixed(1)}s (${(USERS / (wallCreate / 1000)).toFixed(0)} đơn/giây), mã trùng: 0`);
      line(`${USERS} lượt mở Tổng quan cùng lúc: ${(wallDash / 1000).toFixed(1)}s (trung bình ${(wallDash / USERS).toFixed(0)}ms/lượt)`);
      await db.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 900_000);
});
