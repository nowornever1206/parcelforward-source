// @vitest-environment node
import { describe, expect, test } from "vitest";
import { openDatabase } from "@/server/db";
import { claimClientOp } from "@/server/c/core";

// Red team 17/12/2026: a scan id already used for one action, sent again with another action, answered "done",
// changed nothing and left a success line in the audit log. A real replay always repeats the same action.
describe("phone scan ids", () => {
  test("a replay of the same action is skipped; the same id for another action is refused", async () => {
    const db = await openDatabase(undefined, { SEED_DEMO_PASSWORD: "demo-test-password-123" });
    const user = (await db.query<{ id: number }>("select id from staff_users where email = 'kho01@demo.test'")).rows[0].id;
    expect(await claimClientOp(db, user, "reuse-test-0001", "box_add")).toBe(true);
    expect(await claimClientOp(db, user, "reuse-test-0001", "box_add")).toBe(false);
    await expect(claimClientOp(db, user, "reuse-test-0001", "box_seal")).rejects.toThrow(/thao tác khác/);
  });
});
