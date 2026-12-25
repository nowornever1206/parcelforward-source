// @vitest-environment node
import { expect, test } from "vitest";
import { openDatabase } from "@/server/db";
import { login } from "@/server/auth";
import * as co from "@/server/c/orders";
import * as ho from "@/server/c/handover";
import * as dash from "@/server/c/dashboard";
import { quoteAccepted } from "./flow-helpers";

// A driver's parcels already listed on an unconfirmed handover are known to the new-handover screen, so it does
// not pre-select them (they would be refused: "đang nằm trong một bàn giao khác chưa xác nhận").
test("parcels on a pending handover are reported until the warehouse confirms", async () => {
  const PW = "demo-test-password-123";
  const db = await openDatabase(undefined, { SEED_DEMO_PASSWORD: PW });
  const [ql, tx, kho] = await Promise.all(["ql01", "tx01", "kho01"].map(async (e) => (await login(db, `${e}@demo.test`, PW)).user));
  const routeId = (await dash.listRoutes(db))[0].id;
  const { code, token } = await co.createDraft(db, ql, { senderPhone: "0912000111", routeId });
  await co.declare(db, token, {
    senderName: "A", senderAddress: "B", receiverName: "C", receiverPhone: "0909123456", receiverProvince: "Huế", receiverAddress: "Q",
    deliveryMode: "door", payer: "sender", codVnd: 0, parcels: 2, weightKg: 3, items: [{ name: "x", qty: 1 }], noProhibited: true, policyAccepted: true,
  });
  await quoteAccepted(db, ql, code, token);
  const v = (await co.customerView(db, token))!;
  await ho.pickup(db, tx, code, v.pickupPayload!.split(":")[2], v.parcels);
  expect(await ho.parcelsInPendingHandover(db, tx)).toEqual({});
  const { id } = await ho.createHandover(db, tx, { kind: "driver_agency", subjects: [`parcel:${v.parcels[0]}`] });
  expect(await ho.parcelsInPendingHandover(db, tx)).toEqual({ [v.parcels[0]]: id });
  await expect(ho.createHandover(db, tx, { kind: "driver_agency", subjects: v.parcels.map((p) => `parcel:${p}`) })).rejects.toThrow(/bàn giao khác chưa xác nhận/);
  await ho.receiveItem(db, kho, id, v.parcels[0]);
  await ho.confirmHandover(db, kho, id, { allowMissing: false });
  expect(await ho.parcelsInPendingHandover(db, tx)).toEqual({});
});
