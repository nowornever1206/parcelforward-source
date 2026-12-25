// @vitest-environment node
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { openDatabase, type Db } from "@/server/db";
import { login } from "@/server/auth";
import type { StaffActor } from "@/server/audit";
import { backupDatabase, backupKeyFromEnv, mirrorMedia } from "@/server/backup";
import * as co from "@/server/c/orders";
import * as md from "@/server/c/media";
import * as dash from "@/server/c/dashboard";
import * as pv from "@/server/c/privacy";
import { searchTarget } from "@/server/c/search";
import { logError } from "@/server/log";
import { cMediaPath } from "@/server/mediaStore";

// Unit 03: orphan uploads, erasure of free text, no PII in URLs / logs / audit, backups readable only by the app.

const PW = "demo-test-password-123";
const PHONE = "0912333444";
const NAME = "Đỗ Thị Xóahết";
let db: Db;
const u: Record<string, StaffActor> = {};
let routeId: number;

async function declared(phone = PHONE) {
  const { code, token } = await co.createDraft(db, u.ql01, { senderPhone: phone, routeId });
  await co.declare(db, token, {
    senderName: NAME, senderAddress: "5 Ngõ Xóa, Hà Nội", receiverName: "Người Nhận Ba", receiverPhone: "0988111222", receiverProvince: "Hà Nội",
    receiverAddress: "7 Phố Ba", deliveryMode: "door", payer: "sender", codVnd: 0, parcels: 1, weightKg: 2, items: [{ name: "Sách", qty: 1 }], noProhibited: true, policyAccepted: true,
  });
  return { code, token };
}

beforeEach(async () => {
  delete process.env.BLOB_READ_WRITE_TOKEN;
  process.env.MEDIA_DIR = mkdtempSync(join(tmpdir(), "media-u03-"));
  db = await openDatabase(undefined, { SEED_DEMO_PASSWORD: PW });
  for (const e of ["owner", "ql01", "kho01"]) u[e] = (await login(db, `${e}@demo.test`, PW)).user;
  routeId = (await dash.listRoutes(db))[0].id;
});
afterEach(() => vi.restoreAllMocks());

describe("erasure clears the free text around the customer", () => {
  test("incident notes, notification text and file names lose the name and phone", async () => {
    const { code } = await declared();
    const mediaId = (await md.recordMedia(db, u.ql01, { id: randomUUID(), owner: `order:${code}`, purpose: "incident", kind: "photo", fileName: `cccd ${NAME} ${PHONE}.jpg`, mime: "image/jpeg", sizeBytes: 3 })).id;
    await md.reportIncident(db, u.ql01, { subject: `order:${code}`, type: "damaged", note: `Khách ${NAME} gọi ${PHONE}`, mediaId });
    await co.cancelOrder(db, u.ql01, code, `${NAME} đổi ý`);
    const other = await declared("0912000999");
    await md.reportIncident(db, u.ql01, { subject: `order:${other.code}`, type: "damaged", note: "Hộp móp", mediaId: (await md.recordMedia(db, u.ql01, { id: randomUUID(), owner: `order:${other.code}`, purpose: "incident", kind: "photo", fileName: "x.jpg", mime: "image/jpeg", sizeBytes: 3 })).id });

    expect((await pv.eraseSubject(db, u.owner, PHONE)).erased).toEqual([code]);

    const rows = JSON.stringify([
      (await db.query("select note, resolution from c_incidents")).rows,
      (await db.query("select subject, message from c_notifications")).rows,
      (await db.query("select file_name from c_media")).rows,
    ]);
    for (const pii of [NAME, PHONE, "Xóahết"]) expect(rows).not.toContain(pii);
    expect((await db.query("select message from c_notifications where subject = $1 and kind = 'cancelled'", [code])).rows[0]).toEqual({ message: `${code}: ${pv.ERASED}` });
    expect((await db.query("select file_name from c_media where id = $1", [mediaId])).rows[0]).toEqual({ file_name: "photo" });
    // Someone else's incident is untouched.
    expect((await db.query("select note from c_incidents where subject = $1", [`order:${other.code}`])).rows[0]).toEqual({ note: "Hộp móp" });
  });
});

describe("no personal data in URLs, logs or the audit log", () => {
  test("a failed login for an unknown 'email' keeps only a keyed hash", async () => {
    await expect(login(db, PHONE, "wrong-password-123")).rejects.toThrow();
    await expect(login(db, "ql01@demo.test", "wrong-password-123")).rejects.toThrow();
    const rows = (await db.query<{ detail: unknown }>("select detail from audit_log where action = 'auth.login' and outcome = 'failure' order by id")).rows;
    const detail = rows.map((r) => (typeof r.detail === "string" ? JSON.parse(r.detail) : r.detail) as Record<string, unknown>);
    expect(JSON.stringify(detail)).not.toContain(PHONE);
    expect(detail[0]).toMatchObject({ reason: "unknown", emailKey: expect.stringMatching(/^[\w-]{16}$/) });
    expect(detail[1]).toMatchObject({ reason: "password", email: "ql01@demo.test" });
  });

  test("search list path and the pickup scan link carry no phone, name or PIN", async () => {
    await declared();
    await declared("0912333445");
    expect(await searchTarget(db, u.owner, "Xóahết")).toBe("/ops/orders");
    expect(await searchTarget(db, u.ql01, PHONE)).toBe("/ops/orders");
    const { code } = await declared("0912333446");
    const r = await dash.resolveScan(db, u.kho01, `PK:${code}:123456`);
    expect(r).toEqual({ href: `/ops/pickup/${code}`, pin: "123456" });
  });

  test("a database error is logged by code and constraint only", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const err = await db.query("insert into staff_users (email, name, role, password_hash) values ('ql01@demo.test', $1, 'staff', 'x')", [PHONE]).catch((e: unknown) => e);
    logError("test", err);
    const out = JSON.stringify(spy.mock.calls);
    expect(out).toContain("23505");
    expect(out).not.toContain("ql01@demo.test");
    expect(out).not.toContain(PHONE);
  });
});

describe("orphan uploads", () => {
  const owner = () => "order:AAAA-BBBB-C";
  const put = (id: string) => {
    const p = cMediaPath(owner(), id, "jpg");
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, "x");
    return p;
  };

  test("a failed finish deletes the stored file; a recorded file is never deleted", async () => {
    const { code } = await declared();
    const lost = randomUUID();
    await md.startUpload(db, { id: lost, owner: owner(), ext: "jpg" });
    const lostPath = put(lost);
    expect(await md.abandonUpload(db, lost)).toBe(true);
    expect(existsSync(lostPath)).toBe(false);
    expect((await db.query("select 1 from c_media_uploads where id = $1", [lost])).rows).toHaveLength(0);

    const kept = randomUUID();
    const keptOwner = `order:${code}`;
    await md.startUpload(db, { id: kept, owner: keptOwner, ext: "jpg" });
    const keptPath = cMediaPath(keptOwner, kept, "jpg");
    mkdirSync(dirname(keptPath), { recursive: true });
    writeFileSync(keptPath, "x");
    await md.recordMedia(db, u.ql01, { id: kept, owner: keptOwner, purpose: "other", kind: "photo", fileName: "p.jpg", mime: "image/jpeg", sizeBytes: 1 });
    expect((await db.query("select 1 from c_media_uploads where id = $1", [kept])).rows).toHaveLength(0);
    expect(await md.abandonUpload(db, kept)).toBe(false);
    expect(existsSync(keptPath)).toBe(true);
  });

  test("the sweep removes only uploads left unfinished longer than the limit", async () => {
    const [stale, fresh] = [randomUUID(), randomUUID()];
    for (const id of [stale, fresh]) await md.startUpload(db, { id, owner: owner(), ext: "jpg" });
    const [stalePath, freshPath] = [put(stale), put(fresh)];
    await db.query("update c_media_uploads set created_at = now() - interval '3 hours' where id = $1", [stale]);
    expect(await md.sweepUnfinishedUploads(db, new Date())).toEqual({ removed: 1 });
    expect(existsSync(stalePath)).toBe(false);
    expect(existsSync(freshPath)).toBe(true);
    expect((await db.query<{ id: string }>("select id from c_media_uploads")).rows).toEqual([{ id: fresh }]);
  });
});

describe("backups", () => {
  test("production refuses to back up without the owner's key", () => {
    expect(() => backupKeyFromEnv({ NODE_ENV: "production", BACKUP_PUBLIC_KEY: "" })).toThrow(/BACKUP_PUBLIC_KEY/);
    expect(backupKeyFromEnv({ NODE_ENV: "development" })).toBeNull();
  });

  test.skipIf(process.platform === "win32")("backup files are 0600 and folders 0700", async () => {
    const root = mkdtempSync(join(tmpdir(), "bk-u03-"));
    const file = await backupDatabase(db.pglite!, join(root, "pg"), { keep: 3 });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(join(root, "pg")).mode & 0o777).toBe(0o700);
    const media = join(root, "media");
    mkdirSync(join(media, "c-order-X"), { recursive: true });
    writeFileSync(join(media, "c-order-X", "a.jpg"), "x");
    await mirrorMedia(media, join(root, "mirror"), { keepDays: 14, now: new Date(Date.now() + 3_600_000) });
    expect(statSync(join(root, "mirror", "c-order-X", "a.jpg")).mode & 0o777).toBe(0o600);
    expect(statSync(join(root, "mirror", "c-order-X")).mode & 0o777).toBe(0o700);
  });
});
