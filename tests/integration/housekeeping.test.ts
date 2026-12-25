// @vitest-environment node
import { describe, expect, test } from "vitest";
import { openDatabase } from "@/server/db";
import { login } from "@/server/auth";
import { housekeeping } from "@/server/c/retention";

// Load simulation 20/11/2026: tables that only ever grew are cleared by the nightly run, and nothing that
// still matters is touched.
const PW = "demo-test-password-123";

describe("nightly housekeeping", () => {
  test("removes expired sessions, old press ids, stale guess counters, old read notifications — nothing else", async () => {
    const db = await openDatabase(undefined, { SEED_DEMO_PASSWORD: PW });
    const owner = (await login(db, "owner@demo.test", PW)).user; // a live session
    const ql = (await login(db, "ql01@demo.test", PW)).user;
    const old = new Date(Date.now() - 200 * 864e5).toISOString();
    const yesterday2 = new Date(Date.now() - 2 * 864e5).toISOString();

    await db.query("insert into sessions (token_hash, user_id, expires_at) values ('expired-1', $1, $2)", [ql.id, yesterday2]);
    await db.query("insert into c_client_ops (user_id, op_id, action, at) values ($1, 'old-press-0001', 'box_add', $2), ($1, 'new-press-0001', 'box_add', now())", [ql.id, old]);
    await db.query("insert into c_attempts (key, failures, updated_at) values ('link:stale', 2, $1), ('link:fresh', 2, now())", [yesterday2]);
    await db.query("insert into c_attempts (key, failures, locked_until, updated_at) values ('link:locked', 0, now() + interval '10 minutes', $1)", [yesterday2]);
    await db.query("insert into lookup_attempts (key, failures, window_started_at) values ('phone:stale', 2, $1), ('phone:fresh', 1, now())", [yesterday2]);
    await db.query(
      `insert into c_notifications (agency_id, kind, message, created_at, read_at) values
         (null, 'x', 'cũ đã đọc', $1, $1), (null, 'x', 'cũ chưa đọc', $1, null), (null, 'x', 'mới đã đọc', now(), now())`, [old],
    );
    // Customer (Google) sessions: 90-day cookies, one row per sign-in, removed before only on sign-out (QA 17/12/2026).
    const acc = (await db.query<{ id: number }>("insert into c_customer_accounts (google_sub, email) values ('hk-sub', 'hk@example.com') returning id")).rows[0].id;
    await db.query("insert into c_customer_sessions (token_hash, account_id, expires_at) values ('cust-expired', $1, $2), ('cust-live', $1, now() + interval '1 day')", [acc, yesterday2]);
    const auditBefore = (await db.query<{ n: number }>("select count(*)::int as n from audit_log")).rows[0].n;

    await expect(housekeeping(db, ql)).rejects.toThrow(/quyền/);
    const r = await housekeeping(db, { type: "system" });
    expect(r).toEqual({ sessions: 1, customerSessions: 1, clientOps: 1, attempts: 1, lookupAttempts: 1, notifications: 1 });

    const left = async (sql: string) => (await db.query<{ v: string }>(sql)).rows.map((x) => x.v).sort();
    expect((await db.query("select 1 from sessions where user_id = $1", [owner.id])).rows.length).toBe(1); // live session kept
    expect(await left("select token_hash as v from c_customer_sessions")).toEqual(["cust-live"]);
    expect(await left("select op_id as v from c_client_ops where op_id like '%-press-0001'")).toEqual(["new-press-0001"]);
    expect(await left("select key as v from c_attempts where key like 'link:%'")).toEqual(["link:fresh", "link:locked"]); // a running lock stays
    expect(await left("select message as v from c_notifications where kind = 'x'")).toEqual(["cũ chưa đọc", "mới đã đọc"]);
    // The audit log only gains the run's own line.
    expect((await db.query<{ n: number }>("select count(*)::int as n from audit_log")).rows[0].n).toBe(auditBefore + 1);
  });
});
