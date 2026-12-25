// @vitest-environment node
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { openDatabase, type Db } from "@/server/db";
import { login } from "@/server/auth";
import type { StaffActor } from "@/server/audit";
import * as co from "@/server/c/orders";
import { inspected, quoteAccepted } from "./flow-helpers";
import * as ho from "@/server/c/handover";
import * as bx from "@/server/c/boxes";
import * as dash from "@/server/c/dashboard";

// H5: a queued scan sent twice (the first reply was lost) must not be applied twice.
const PW = "demo-test-password-123";
let db: Db;
const u: Record<string, StaffActor> = {};
let routeId: number;

const declareInput = (): co.DeclareInput => ({
  senderName: "Nguyễn Văn Gửi", senderAddress: "12 Phố Huế, Hà Nội", receiverName: "Trần Thị Nhận", receiverPhone: "0909123456",
  receiverProvince: "TP. Hồ Chí Minh", receiverAddress: "34 Lê Lợi, Quận 1", deliveryMode: "door", payer: "receiver", codVnd: 0,
  parcels: 2, weightKg: 6, items: [{ name: "Áo khoác", qty: 2 }], noProhibited: true, policyAccepted: true,
});

async function pickedUp() {
  const { code, token } = await co.createDraft(db, u.ql01, { senderPhone: "0912000111", routeId });
  await co.declare(db, token, declareInput());
  await quoteAccepted(db, u.ql01, code, token);
  const view = (await co.customerView(db, token))!;
  await ho.pickup(db, u.tx01, code, view.pickupPayload!.split(":")[2], view.parcels);
  const { id } = await ho.createHandover(db, u.tx01, { kind: "driver_agency", subjects: view.parcels.map((p) => `parcel:${p}`) });
  return { code, parcels: view.parcels, handoverId: id };
}

async function boxItems(box: string) {
  return (await db.query<{ parcels: number }>("select parcels from c_box_items where box_code = $1", [box])).rows.map((r) => Number(r.parcels));
}

describe("offline replay is applied once (H5)", () => {
  beforeEach(async () => {
    db = await openDatabase(undefined, { SEED_DEMO_PASSWORD: PW });
    for (const e of ["ql01", "kho01", "tx01"]) u[e] = (await login(db, `${e}@demo.test`, PW)).user;
    routeId = (await dash.listRoutes(db))[0].id;
  });
  afterEach(async () => { await db.close(); });

  test("adding to a box: the same scan id twice adds the parcels once; a new id adds again", async () => {
    const o = await pickedUp();
    for (const p of o.parcels) await ho.receiveItem(db, u.kho01, o.handoverId, p);
    await ho.confirmHandover(db, u.kho01, o.handoverId, { allowMissing: false });
    await co.startCheck(db, u.kho01, o.code);
    await inspected(db, u.kho01, o.code);
    await co.submitCheck(db, u.kho01, o.code, { parcels: 2, items: 2, weightKg: 6 });
    const { code: box } = await bx.createBox(db, u.kho01, { routeId });

    const first = await bx.addToBox(db, u.kho01, box, o.code, 1, "op-aaaaaaaa-1");
    expect(first.replayed).toBe(false);
    const again = await bx.addToBox(db, u.kho01, box, o.code, 1, "op-aaaaaaaa-1");
    expect(again.replayed).toBe(true);
    expect(await boxItems(box)).toEqual([1]);

    await bx.addToBox(db, u.kho01, box, o.code, 1, "op-aaaaaaaa-2");
    expect(await boxItems(box)).toEqual([2]);
  });

  test("receiving a handover item: a repeated scan id changes nothing", async () => {
    const o = await pickedUp();
    await ho.receiveItem(db, u.kho01, o.handoverId, o.parcels[0], undefined, "op-bbbbbbbb-1");
    const at = async () => String((await db.query<{ t: string }>("select received_at::text as t from c_handover_items where handover_id = $1 and received", [o.handoverId])).rows.map((r) => r.t));
    const first = await at();
    const r = await ho.receiveItem(db, u.kho01, o.handoverId, o.parcels[0], undefined, "op-bbbbbbbb-1");
    expect(r.replayed).toBe(true);
    expect(await at()).toBe(first);
  });

  test("a failed attempt does not burn the scan id, so the retry still runs", async () => {
    const o = await pickedUp();
    const { code: box } = await bx.createBox(db, u.ql01, { routeId });
    await expect(bx.addToBox(db, u.ql01, box, o.code, 1, "op-cccccccc-1")).rejects.toThrow(/kiểm xong/);
    expect((await db.query("select 1 from c_client_ops where op_id = 'op-cccccccc-1'")).rows.length).toBe(0);
  });

  test("ids are per user and must look like an id", async () => {
    const o = await pickedUp();
    await expect(ho.receiveItem(db, u.kho01, o.handoverId, o.parcels[0], undefined, "x';--")).rejects.toThrow(/không hợp lệ/);
  });
});
