// @vitest-environment node
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { openDatabase, type Db } from "@/server/db";
import { login } from "@/server/auth";
import type { StaffActor } from "@/server/audit";
import * as co from "@/server/c/orders";
import * as ho from "@/server/c/handover";
import * as bx from "@/server/c/boxes";
import * as bg from "@/server/c/bags";
import * as md from "@/server/c/media";
import * as lim from "@/server/c/limits";
import * as dash from "@/server/c/dashboard";
import { inspected, quoteAccepted } from "./flow-helpers";

// Unit 08: every op a phone can queue is applied once per (user, op_id), and the replay re-checks state and the
// signed-in account at the time it arrives.

const PW = "demo-test-password-123";
let db: Db;
const u: Record<string, StaffActor> = {};
let routeId: number;
const AT = () => new Date(Date.now() - 60_000).toISOString();
const op = (user: StaffActor, n: string) => `u${user.id}-0000-0000-${n.padStart(4, "0")}`;

const declareInput = (): co.DeclareInput => ({
  senderName: "Nguyễn Văn Gửi", senderAddress: "12 Phố Huế, Hà Nội", receiverName: "Trần Thị Nhận", receiverPhone: "0909123456",
  receiverProvince: "TP. Hồ Chí Minh", receiverAddress: "34 Lê Lợi, Quận 1", deliveryMode: "door", payer: "receiver", codVnd: 0,
  parcels: 2, weightKg: 6, items: [{ name: "Áo khoác", qty: 2 }], noProhibited: true, policyAccepted: true,
});

let mediaSeq = 0;
async function photo(actor: StaffActor, owner: string, purpose: md.Purpose) {
  const id = `00000000-0000-4000-8008-${String(++mediaSeq).padStart(12, "0")}`;
  await md.recordMedia(db, actor, { id, owner, purpose, kind: "photo", fileName: "p.jpg", mime: "image/jpeg", sizeBytes: 1000 });
  return id;
}

async function accepted() {
  const { code, token } = await co.createDraft(db, u.ql01, { senderPhone: "0912000111", routeId });
  await co.declare(db, token, declareInput());
  await quoteAccepted(db, u.ql01, code, token);
  const v = (await co.customerView(db, token))!;
  return { code, pin: v.pickupPayload!.split(":")[2], parcels: v.parcels };
}

async function pickedUp() {
  const o = await accepted();
  await ho.pickup(db, u.tx01, o.code, o.pin, o.parcels);
  const { id } = await ho.createHandover(db, u.tx01, { kind: "driver_agency", subjects: o.parcels.map((p) => `parcel:${p}`) });
  return { ...o, handoverId: id };
}

async function checkedInBox() {
  const o = await pickedUp();
  for (const p of o.parcels) await ho.receiveItem(db, u.kho01, o.handoverId, p);
  await ho.confirmHandover(db, u.kho01, o.handoverId, { allowMissing: false });
  await co.startCheck(db, u.kho01, o.code);
  await inspected(db, u.kho01, o.code);
  await co.submitCheck(db, u.kho01, o.code, { parcels: 2, items: 2, weightKg: 6 });
  const { code: box } = await bx.createBox(db, u.kho01, { routeId });
  await bx.addToBox(db, u.kho01, box, o.code, 2);
  await bx.measureBox(db, u.kho01, box, { kg: 6, l: 30, w: 20, h: 20 });
  return { ...o, box };
}

const count = async (sql: string, p: unknown[]) => Number((await db.query<{ c: number }>(`select count(*)::int as c from (${sql}) x`, p)).rows[0].c);

beforeEach(async () => {
  db = await openDatabase(undefined, { SEED_DEMO_PASSWORD: PW });
  for (const e of ["owner", "ql01", "kho01", "tx01", "ql02"]) u[e] = (await login(db, `${e}@demo.test`, PW)).user;
  routeId = (await dash.listRoutes(db))[0].id;
});
afterEach(async () => { await db.close(); });

describe("replay is applied once per op id", () => {
  test("pickup (with the receive-code limit) and handover confirm", async () => {
    const o = await accepted();
    const first = await lim.pickupWithLimit(db, u.tx01, o.code, o.pin, o.parcels, op(u.tx01, "1"), AT());
    expect(first.replayed).toBe(false);
    const again = await lim.pickupWithLimit(db, u.tx01, o.code, o.pin, o.parcels, op(u.tx01, "1"), AT());
    expect(again.replayed).toBe(true);
    expect(await count("select 1 from c_handovers where order_code = $1", [o.code])).toBe(1);

    const { id } = await ho.createHandover(db, u.tx01, { kind: "driver_agency", subjects: o.parcels.map((p) => `parcel:${p}`) });
    for (const [i, p] of o.parcels.entries()) await ho.receiveItem(db, u.kho01, id, p, undefined, op(u.kho01, `1${i}`), AT());
    await ho.confirmHandover(db, u.kho01, id, { allowMissing: false }, op(u.kho01, "2"), AT());
    const moves = await count("select 1 from c_custody_moves where handover_id = $1", [id]);
    const r = await ho.confirmHandover(db, u.kho01, id, { allowMissing: false }, op(u.kho01, "2"), AT());
    expect(r.replayed).toBe(true);
    expect(await count("select 1 from c_custody_moves where handover_id = $1", [id])).toBe(moves);
    expect((await db.query<{ client_at: string | null }>("select client_at from c_client_ops where op_id = $1", [op(u.kho01, "2")])).rows[0].client_at).not.toBeNull();
  });

  test("box seal, bag add, bag seal and incident", async () => {
    const o = await checkedInBox();
    const seal = await photo(u.kho01, `box:${o.box}`, "seal_departure");
    await bx.sealBox(db, u.kho01, o.box, { sealNo: "S-1", mediaId: seal }, op(u.kho01, "3"), AT());
    expect((await bx.sealBox(db, u.kho01, o.box, { sealNo: "S-1", mediaId: seal }, op(u.kho01, "3"), AT())).replayed).toBe(true);
    // The same action under a new id is a new request: the server re-checks the state and refuses it.
    await expect(bx.sealBox(db, u.kho01, o.box, { sealNo: "S-1", mediaId: seal }, op(u.kho01, "4"), AT())).rejects.toThrow(/đã niêm phong/);

    const { code: bag } = await bg.createMasterBag(db, u.kho01, { routeId });
    await bg.addBoxToMasterBag(db, u.kho01, bag, o.box, op(u.kho01, "5"), AT());
    expect((await bg.addBoxToMasterBag(db, u.kho01, bag, o.box, op(u.kho01, "5"), AT())).replayed).toBe(true);
    const bagSeal = await photo(u.kho01, `bag:${bag}`, "seal_departure");
    await bg.sealMasterBag(db, u.kho01, bag, { sealNo: "G-1", mediaId: bagSeal }, op(u.kho01, "6"), AT());
    expect((await bg.sealMasterBag(db, u.kho01, bag, { sealNo: "G-1", mediaId: bagSeal }, op(u.kho01, "6"), AT())).replayed).toBe(true);

    const pic = await photo(u.kho01, `box:${o.box}`, "incident");
    const input = { subject: `box:${o.box}`, type: "damaged", note: "Thùng móp góc", mediaId: pic };
    await md.reportIncident(db, u.kho01, input, op(u.kho01, "7"), AT());
    await md.reportIncident(db, u.kho01, input, op(u.kho01, "7"), AT());
    expect(await count("select 1 from c_incidents where subject = $1 and type = 'damaged'", [`box:${o.box}`])).toBe(1);
  });
});

describe("replay re-checks state and the signed-in account", () => {
  test("an op saved by another account on the phone is refused and not recorded", async () => {
    const o = await pickedUp();
    await expect(ho.receiveItem(db, u.ql01, o.handoverId, o.parcels[0], undefined, op(u.kho01, "8"), AT())).rejects.toThrow(/tài khoản khác/);
    expect(await count("select 1 from c_client_ops where op_id = $1", [op(u.kho01, "8")])).toBe(0);
    expect(await count("select 1 from c_handover_items where handover_id = $1 and received", [o.handoverId])).toBe(0);
  });

  test("a handover cancelled while the scan waited: refused, nothing written, the id is not burned", async () => {
    const o = await pickedUp();
    await ho.cancelHandover(db, u.tx01, o.handoverId);
    await expect(ho.receiveItem(db, u.kho01, o.handoverId, o.parcels[0], undefined, op(u.kho01, "9"), AT())).rejects.toThrow(/đã đóng/);
    await expect(ho.confirmHandover(db, u.kho01, o.handoverId, { allowMissing: true }, op(u.kho01, "10"), AT())).rejects.toThrow(/đã đóng/);
    expect(await count("select 1 from c_client_ops where user_id = $1", [u.kho01.id])).toBe(0);
  });

  test("an account moved to another agency before the replay cannot seal its old agency's box", async () => {
    const o = await checkedInBox();
    const seal = await photo(u.kho01, `box:${o.box}`, "seal_departure");
    await db.query("update staff_users set agency_id = $2 where id = $1", [u.kho01.id, u.ql02.agencyId]);
    const moved = (await login(db, "kho01@demo.test", PW)).user; // the session is re-read on every action
    await expect(bx.sealBox(db, moved, o.box, { sealNo: "S-1", mediaId: seal }, op(moved, "11"), AT())).rejects.toThrow(/Không tìm thấy/);
    expect((await db.query<{ status: string }>("select status from c_boxes where code = $1", [o.box])).rows[0].status).toBe("open");
  });
});
