// @vitest-environment node
import { afterEach, beforeEach, expect, test } from "vitest";
import { openDatabase, type Db } from "@/server/db";
import * as acc from "@/server/c/accounts";
import { takeAttempt } from "@/server/c/limits";

// Security review 2026-12-05: tries are counted before they are checked, so a burst of parallel guesses
// cannot all pass the "locked?" read before the first failure is written.

const PW = "demo-test-password-123";
let db: Db;

beforeEach(async () => { db = await openDatabase(undefined, { SEED_DEMO_PASSWORD: PW }); });
afterEach(async () => { await db.close(); });

test("takeAttempt hands out at most max slots, then locks", async () => {
  const got = await Promise.all(Array.from({ length: 12 }, () => takeAttempt(db, "t:burst", 5)));
  expect(got.filter((g) => "count" in g)).toHaveLength(5);
  expect("until" in (await takeAttempt(db, "t:burst", 5))).toBe(true);
});

test("20 parallel wrong passwords: at most 5 are checked and the right one is then refused", async () => {
  const tries = await Promise.allSettled(Array.from({ length: 20 }, (_, i) => acc.loginWithLimit(db, "kho01@demo.test", `wrong-${i}-xxxxxxxx`, undefined, false, "203.0.113.7")));
  const checked = tries.filter((t) => t.status === "rejected" && !/tạm khóa|quá nhiều/.test(String((t as PromiseRejectedResult).reason?.message)));
  expect(tries.every((t) => t.status === "rejected")).toBe(true);
  expect(checked.length).toBeLessThanOrEqual(4); // the 5th wrong one answers "tạm khóa"
  await expect(acc.loginWithLimit(db, "kho01@demo.test", PW, undefined, false, "203.0.113.7")).rejects.toThrow(/tạm khóa|quá nhiều/);
});

test("right passwords from one shared address never lock it", async () => {
  for (let i = 0; i < 25; i++) await acc.loginWithLimit(db, "kho01@demo.test", PW, undefined, false, "198.51.100.9");
});

test("the public order form limit holds under a parallel burst", async () => {
  const { newOrderGate, NEW_ORDERS_PER_HOUR } = await import("@/server/c/limits");
  const r = await Promise.allSettled(Array.from({ length: NEW_ORDERS_PER_HOUR + 10 }, () => newOrderGate(db, "192.0.2.50")));
  expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(NEW_ORDERS_PER_HOUR);
});

test("4 typos, then a double-clicked right password: signs in and does not lock the account", async () => {
  const ip = "203.0.113.77";
  for (let i = 0; i < 4; i++) await expect(acc.loginWithLimit(db, "kho01@demo.test", `typo-${i}-xxxxxxxx`, undefined, false, ip)).rejects.toThrow();
  const two = await Promise.allSettled([1, 2].map(() => acc.loginWithLimit(db, "kho01@demo.test", PW, undefined, false, ip)));
  expect(two.some((t) => t.status === "fulfilled")).toBe(true);
  await expect(acc.loginWithLimit(db, "kho01@demo.test", PW, undefined, false, ip)).resolves.toBeTruthy();
});
