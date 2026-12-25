"use server";

import { getDb } from "@/server/db";
import * as bx from "@/server/c/boxes";
import * as bg from "@/server/c/bags";
import * as dash from "@/server/c/dashboard";
import * as ho from "@/server/c/handover";
import * as lg from "@/server/c/ledger";
import * as lim from "@/server/c/limits";
import { clientKey } from "@/server/clientKey";
import * as md from "@/server/c/media";
import * as co from "@/server/c/orders";
import * as pa from "@/server/c/partner";
import * as ps from "@/server/c/packSuggest";
import * as tr from "@/server/c/trips";
import { clearCustomerSessionCookie, currentUser, customerSessionToken, linkDeviceCookie, requireActionUser, setCustomerProfileCookie, setLinkDeviceCookie, verifiedCustomerProfile } from "@/server/session";
import * as ca from "@/server/c/customerAuth";
import { requireCustomer } from "@/server/c/customerGate";
import type { Db } from "@/server/db";
import { verifyLinkDevice } from "@/server/c/linkDevice";
import { safe, type ActionResult } from "./result";

// Server actions for the consolidation area. Every action re-reads the signed-in account from the
// session cookie; the agency is never taken from the browser.

const ANY = ["admin", "manager", "staff", "driver", "partner"] as ("admin" | "manager" | "staff" | "driver" | "partner")[];
const me = () => requireActionUser(ANY);

export async function cCreateDraft(input: { senderPhone: string; senderName: string; routeId: number; agencyId?: number }): Promise<ActionResult<{ code: string; token: string }>> {
  return safe(async () => {
    const r = await co.createDraft(await getDb(), await me(), input);
    return { code: r.code, token: r.token };
  });
}
// Customer signed in with Google starts their own order (steps 1–2), owns it at once, then goes on to the link page.
export async function cCreateRequest(input: { senderPhone: string; senderName?: string; agencyId: number; dest: co.Destination }): Promise<ActionResult<{ token: string }>> {
  return safe(async () => {
    const me = await requireCustomer();
    const db = await getDb();
    await lim.newOrderGate(db, await clientKey());
    const r = await co.createDraftPublic(db, input);
    await ca.claimOrder(db, me.id, r.code);
    return { token: r.token };
  });
}
// "Đơn của tôi": open an order the signed-in account owns. In progress → a fresh link; finished → its tracking page.
export async function cOpenMyOrder(code: string): Promise<ActionResult<{ href: string }>> {
  return safe(async () => {
    const me = await requireCustomer();
    const token = await ca.reopenOwnedOrder(await getDb(), me, String(code));
    return { href: token ? `/k/${token}` : `/track/${encodeURIComponent(String(code))}` };
  });
}
const customerSession = async (db: Db) => ca.customerForSession(db, await customerSessionToken());

export async function cCustomerLogout(): Promise<ActionResult> {
  return safe(async () => {
    await ca.customerLogout(await getDb(), await customerSessionToken());
    await clearCustomerSessionCookie();
    return null;
  });
}
// System owner: takes an order off the Google account that opened it (customer used the wrong account).
export async function cUnbindOrderAccount(code: string): Promise<ActionResult> {
  return safe(async () => { await ca.unbindOrderAccount(await getDb(), await requireActionUser(["admin"]), String(code)); return null; });
}
export async function cRegenerateLink(code: string): Promise<ActionResult<{ token: string }>> {
  return safe(async () => co.regenerateLink(await getDb(), await me(), code));
}
export async function cDeclare(token: string, input: co.DeclareInput): Promise<ActionResult> {
  return safe(async () => {
    const db = await getDb();
    const gate = await lim.linkGate(db, String(token), await clientKey());
    if (gate.status !== "ok") throw lim.linkRefusal(gate);
    await ca.requireLinkLogin(db, gate.code, await customerSession(db));
    const [staffSession, verifiedProfile, device] = await Promise.all([currentUser(), verifiedCustomerProfile(), linkDeviceCookie(gate.code)]);
    const res = await co.declare(db, String(token), input, {
      isStaffDevice: Boolean(staffSession),
      verifiedProfile,
      device,
    });
    if (res.deviceSecret) await setLinkDeviceCookie(gate.code, res.deviceSecret);
    // Only stamp signed HttpOnly returning-customer cookie when this is NOT a logged-in staff device
    // AND the customer is claiming a new profile or already proved ownership via matching pf_cust!
    if (!staffSession && res.canSetProfileCookie) {
      await setCustomerProfileCookie(res.customerId, res.customerVersion);
    }
    return null;
  });
}
export async function cConfirmQuote(token: string, input: { termsAccepted: boolean; feeVnd: number }): Promise<ActionResult> {
  return safe(async () => {
    const db = await getDb();
    const gate = await lim.linkGate(db, String(token), await clientKey());
    if (gate.status !== "ok") throw lim.linkRefusal(gate);
    await ca.requireLinkLogin(db, gate.code, await customerSession(db));
    await co.confirmQuote(db, String(token), { termsAccepted: input.termsAccepted === true, feeVnd: Number(input.feeVnd) }, await linkDeviceCookie(gate.code));
    return null;
  });
}
// A browser the customer did not declare on proves it is theirs with the receiver's phone number.
export async function cVerifyLinkDevice(token: string, receiverPhone: string): Promise<ActionResult> {
  return safe(async () => {
    const db = await getDb();
    const gate = await lim.linkGate(db, String(token), await clientKey());
    if (gate.status !== "ok") throw lim.linkRefusal(gate);
    await ca.requireLinkLogin(db, gate.code, await customerSession(db));
    const { secret } = await verifyLinkDevice(db, gate.code, String(receiverPhone ?? ""));
    await setLinkDeviceCookie(gate.code, secret);
    return null;
  });
}
export async function cQuoteOrder(code: string, input: { feeVnd: number; note?: string }): Promise<ActionResult> {
  return safe(async () => { await co.quoteOrder(await getDb(), await me(), code, { feeVnd: Number(input.feeVnd), note: String(input.note ?? "") }); return null; });
}
export async function cStartCheck(code: string): Promise<ActionResult> {
  return safe(async () => { await co.startCheck(await getDb(), await me(), code); return null; });
}
export async function cSubmitCheck(code: string, input: { parcels: number; items: number; weightKg: number }): Promise<ActionResult<{ blocked: boolean; diffs: string[]; weightWarning: boolean }>> {
  return safe(async () => {
    const r = await co.submitCheck(await getDb(), await me(), code, { parcels: Number(input.parcels), items: Number(input.items), weightKg: Number(input.weightKg) });
    return { blocked: r.blocked, diffs: r.diffs, weightWarning: r.weightWarning };
  });
}
export async function cResolveBlock(code: string, input: { mode: "approve" | "incident"; reason: string; incidentId?: number }): Promise<ActionResult> {
  return safe(async () => { await co.resolveBlock(await getDb(), await me(), code, input); return null; });
}
export async function cEditOrder(code: string, version: number, changes: Record<string, string>, reason: string): Promise<ActionResult> {
  return safe(async () => { await co.editOrder(await getDb(), await me(), code, Number(version), changes, reason); return null; });
}
// Unit 10a (M4): the owner approves or rejects a receiver change a manager asked for after checking.
export async function cDecidePiiChange(code: string, approve: boolean): Promise<ActionResult> {
  return safe(async () => { await co.decidePiiChange(await getDb(), await requireActionUser(["admin"]), String(code), Boolean(approve)); return null; });
}
export async function cCancelOrder(code: string, reason: string): Promise<ActionResult> {
  return safe(async () => { await co.cancelOrder(await getDb(), await me(), code, String(reason)); return null; });
}
export async function cTransferOrderAgency(code: string, toAgencyId: number, reason: string): Promise<ActionResult<{ fromAgencyCode: string; toAgencyCode: string; originAgencyCode: string; reason: string }>> {
  return safe(async () => co.transferOrderAgency(await getDb(), await me(), code, { toAgencyId: Number(toAgencyId), reason: String(reason) }));
}
export async function cClaimOrderPic(code: string): Promise<ActionResult<{ orderCode: string; fromPic: string | null; toPic: string }>> {
  return safe(async () => co.claimOrderPic(await getDb(), await me(), String(code)));
}
// opId: one id per button press (usePressId), so a retried press after a lost reply never writes twice.
export async function cCustomerPayment(code: string, input: { amountVnd: number; method: string; note: string }, opId?: string): Promise<ActionResult> {
  return safe(async () => { await co.recordCustomerPayment(await getDb(), await me(), code, { ...input, amountVnd: Math.round(Number(input.amountVnd)) }, opId); return null; });
}

export async function cPickup(code: string, pin: string, parcels: string[], opId?: string, clientAt?: string): Promise<ActionResult<{ handoverId: number; received: number; missing: string[] }>> {
  return safe(async () => lim.pickupWithLimit(await getDb(), await me(), code, String(pin), parcels.map(String), opId === undefined ? undefined : String(opId), clientAt === undefined ? undefined : String(clientAt)));
}
export async function cCreateHandover(input: { kind: "driver_agency" | "agency_trip" | "trip_partner"; subjects: string[]; tripCode?: string }): Promise<ActionResult<{ id: number }>> {
  return safe(async () => ho.createHandover(await getDb(), await me(), input));
}
export async function cReceiveItem(id: number, code: string, arrival?: { sealNo: string; mediaId: string }, opId?: string, clientAt?: string): Promise<ActionResult<{ subject: string; held?: boolean }>> {
  return safe(async () => ho.receiveItem(await getDb(), await me(), Number(id), String(code), arrival, opId === undefined ? undefined : String(opId), clientAt === undefined ? undefined : String(clientAt)));
}
export async function cConfirmHandover(id: number, allowMissing: boolean, note?: string, opId?: string, clientAt?: string): Promise<ActionResult<{ received: number; missing: string[] | number }>> {
  return safe(async () => ho.confirmHandover(await getDb(), await me(), Number(id), { allowMissing: Boolean(allowMissing), note }, opId === undefined ? undefined : String(opId), clientAt === undefined ? undefined : String(clientAt)));
}
export async function cCancelHandover(id: number): Promise<ActionResult> {
  return safe(async () => { await ho.cancelHandover(await getDb(), await me(), Number(id)); return null; });
}

export async function cCreateBox(routeId: number): Promise<ActionResult<{ code: string; extCode: string }>> {
  return safe(async () => bx.createBox(await getDb(), await me(), { routeId: Number(routeId) }));
}
// Unit 17: advice only, nothing is written. The program path and runner are never taken from the browser.
export async function cSuggestBoxes(routeId: number): Promise<ActionResult<ps.Suggestion>> {
  return safe(async () => ps.suggestBoxes(await getDb(), await me(), Number(routeId)));
}
export async function cAddToBox(box: string, order: string, parcels: number, opId?: string, clientAt?: string): Promise<ActionResult> {
  return safe(async () => { await bx.addToBox(await getDb(), await me(), box, order, Number(parcels), opId === undefined ? undefined : String(opId), clientAt === undefined ? undefined : String(clientAt)); return null; });
}
export async function cRemoveFromBox(box: string, order: string): Promise<ActionResult> {
  return safe(async () => { await bx.removeFromBox(await getDb(), await me(), box, order); return null; });
}
export async function cMeasureBox(box: string, m: { kg: number; l: number; w: number; h: number }): Promise<ActionResult> {
  return safe(async () => { await bx.measureBox(await getDb(), await me(), box, { kg: Number(m.kg), l: Number(m.l), w: Number(m.w), h: Number(m.h) }); return null; });
}
export async function cSealBox(box: string, sealNo: string, mediaId: string, opId?: string, clientAt?: string): Promise<ActionResult> {
  return safe(async () => { await bx.sealBox(await getDb(), await me(), box, { sealNo, mediaId }, opId === undefined ? undefined : String(opId), clientAt === undefined ? undefined : String(clientAt)); return null; });
}

export async function cReleaseHeldBox(box: string, reason: string): Promise<ActionResult> {
  return safe(async () => { await bx.releaseHeldBox(await getDb(), await me(), box, reason); return null; });
}

// SPX Master Bagging ("Mã bao tổng / Mã lồng")
export async function cCreateMasterBag(routeId: number): Promise<ActionResult<{ code: string; extCode: string }>> {
  return safe(async () => bg.createMasterBag(await getDb(), await me(), { routeId: Number(routeId) }));
}
export async function cAddBoxToMasterBag(bagCode: string, boxCode: string, opId?: string, clientAt?: string): Promise<ActionResult<{ bagCode: string; boxCode: string }>> {
  return safe(async () => bg.addBoxToMasterBag(await getDb(), await me(), bagCode, boxCode, opId === undefined ? undefined : String(opId), clientAt === undefined ? undefined : String(clientAt)));
}
export async function cRemoveBoxFromMasterBag(bagCode: string, boxCode: string): Promise<ActionResult<{ bagCode: string; boxCode: string }>> {
  return safe(async () => bg.removeBoxFromMasterBag(await getDb(), await me(), bagCode, boxCode));
}
export async function cSealMasterBag(bagCode: string, sealNo: string, mediaId: string, opId?: string, clientAt?: string): Promise<ActionResult<{ code: string; sealNo: string; boxes: number }>> {
  return safe(async () => bg.sealMasterBag(await getDb(), await me(), bagCode, { sealNo, mediaId }, opId === undefined ? undefined : String(opId), clientAt === undefined ? undefined : String(clientAt)));
}

export async function cReportIncident(input: { subject: string; type: string; note: string; mediaId: string }, opId?: string, clientAt?: string): Promise<ActionResult<{ id: number }>> {
  return safe(async () => md.reportIncident(await getDb(), await me(), input, opId === undefined ? undefined : String(opId), clientAt === undefined ? undefined : String(clientAt)));
}
export async function cCloseIncident(id: number, resolution: string): Promise<ActionResult> {
  return safe(async () => { await md.closeIncident(await getDb(), await me(), Number(id), resolution); return null; });
}

export async function cHandToEllie(code: string, input: { mediaId: string; trackings: Record<string, string> }): Promise<ActionResult<{ trip: string; orders: number; boxes: number }>> {
  return safe(async () => tr.handToEllie(await getDb(), await me(), String(code), { mediaId: String(input.mediaId), trackings: Object.fromEntries(Object.entries(input.trackings ?? {}).map(([k, v]) => [String(k), String(v)])) }));
}
export async function cCreateTrip(input: { routeId: number; driverId: number; partnerId?: number | null }): Promise<ActionResult<{ code: string }>> {
  return safe(async () => tr.createTrip(await getDb(), await me(), input));
}
export async function cCloseTrip(code: string): Promise<ActionResult> {
  return safe(async () => { await tr.closeTrip(await getDb(), await me(), code); return null; });
}

export async function cDeliver(order: string, collectedVnd: number, note: string, mediaId?: string, freightCollectedVnd?: number): Promise<ActionResult> {
  return safe(async () => {
    await pa.deliver(await getDb(), await me(), order, {
      collectedVnd: Math.round(Number(collectedVnd)), note, mediaId,
      // A page that did not show the freight (opened before this field existed) reports 0, which needs a reason.
      freightCollectedVnd: Math.round(Number(freightCollectedVnd ?? 0)),
    });
    return null;
  });
}
export async function cRefuse(order: string, note: string, mediaId: string): Promise<ActionResult> {
  return safe(async () => { await pa.refuse(await getDb(), await me(), order, { note, mediaId }); return null; });
}

export async function cRecordCod(orderCode: string, stage: "remitted_to_owner" | "paid_to_agency" | "paid_to_customer", amountVnd: number, note: string, opId?: string, kind: "cod" | "freight" = "cod"): Promise<ActionResult> {
  return safe(async () => { await lg.recordCod(await getDb(), await me(), { orderCode, stage, amountVnd: Math.round(Number(amountVnd)), note, kind: kind === "freight" ? "freight" : "cod" }, opId); return null; });
}
export async function cAgencyEntry(input: { agencyId: number; kind: "payment" | "adjustment"; amountVnd: number; note: string }, opId?: string): Promise<ActionResult> {
  return safe(async () => { await lg.recordAgencyEntry(await getDb(), await me(), { ...input, amountVnd: Math.round(Number(input.amountVnd)) }, opId); return null; });
}

export async function cScan(code: string): Promise<ActionResult<{ href: string; pin?: string }>> {
  return safe(async () => dash.resolveScan(await getDb(), await me(), String(code)));
}
export async function cMarkRead(): Promise<ActionResult> {
  return safe(async () => { await dash.markNotificationsRead(await getDb(), await me()); return null; });
}
export async function cCreateAgency(code: string, name: string): Promise<ActionResult> {
  return safe(async () => { await dash.createAgency(await getDb(), await me(), { code, name }); return null; });
}
export async function cCreateAccount(input: { email: string; name: string; role: string; agencyId: number | null; password: string }): Promise<ActionResult> {
  return safe(async () => {
    const user = await requireActionUser(["admin", "manager"]);
    await dash.createAccount(await getDb(), user, input);
    return null;
  });
}
