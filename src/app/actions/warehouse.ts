"use server";

import { ServiceError } from "@/server/audit";
import { asActor, getDb } from "@/server/db";
import * as orders from "@/server/orders";
import { requireLegacyWarehouseAction } from "@/server/session";
import { safe, type ActionResult } from "./result";

const requireLegacyStaff = () => requireLegacyWarehouseAction();

export async function receiveAction(code: string, version: number, count: number, note: string): Promise<ActionResult> {
  return safe(async () => {
    await orders.receiveOrder(await getDb(), await requireLegacyStaff(), code, version, Number(count), String(note ?? ""));
    return null;
  });
}

export async function startInspectionAction(code: string, version: number): Promise<ActionResult> {
  return safe(async () => {
    await orders.startInspection(await getDb(), await requireLegacyStaff(), code, version);
    return null;
  });
}

export async function itemResultAction(code: string, version: number, itemId: number, result: "ok" | "missing" | "wrong" | "damaged", actualQty: number | null, note: string): Promise<ActionResult> {
  return safe(async () => {
    await orders.setItemResult(await getDb(), await requireLegacyStaff(), code, version, itemId, result, actualQty, String(note ?? ""));
    return null;
  });
}

export async function extraItemAction(code: string, version: number, name: string, qty: number): Promise<ActionResult> {
  return safe(async () => {
    await orders.addExtraItem(await getDb(), await requireLegacyStaff(), code, version, String(name), Number(qty));
    return null;
  });
}

export async function measurementsAction(code: string, version: number, parcels: { id: number; kg: number; l: number; w: number; h: number }[]): Promise<ActionResult> {
  return safe(async () => {
    await orders.saveMeasurements(await getDb(), await requireLegacyStaff(), code, version, parcels);
    return null;
  });
}

export async function finalizeAction(code: string, version: number): Promise<ActionResult<{ needsConfirm: boolean; officialVnd: number }>> {
  return safe(async () => {
    const r = await orders.finalizeProcessing(await getDb(), await requireLegacyStaff(), code, version);
    return { needsConfirm: r.needsConfirm, officialVnd: r.officialVnd };
  });
}

export async function shipmentAction(code: string, version: number, carrier: string, tracking: string): Promise<ActionResult<{ duplicateOf: string | null }>> {
  return safe(async () => {
    const r = await orders.setShipment(await getDb(), await requireLegacyStaff(), code, version, String(carrier), String(tracking));
    return { duplicateOf: r.duplicateOf };
  });
}

export async function dispatchAction(code: string, version: number): Promise<ActionResult> {
  return safe(async () => {
    await orders.dispatchOrder(await getDb(), await requireLegacyStaff(), code, version);
    return null;
  });
}

// Scanner and code box: the order exists? (staff only, so no enumeration risk for customers)
export async function findOrderAction(raw: string): Promise<ActionResult<{ code: string }>> {
  return safe(async () => {
    const db = asActor(await getDb(), await requireLegacyStaff());
    const term = String(raw ?? "").trim();
    const exact = await orders.getOrderDetail(db, term);
    if (exact) return { code: exact.code };
    const hits = term.length >= 3 ? await orders.listOrders(db, { search: term }) : [];
    if (hits.length === 1) return { code: hits[0].code };
    throw new ServiceError(hits.length > 1 ? `Có ${hits.length} đơn khớp. Nhập đầy đủ mã đơn hoặc tìm trong danh sách.` : "Không tìm thấy đơn. Kiểm tra lại mã.");
  });
}

// Packing station: the scanned order and whether a packing video can still be attached to it.
export async function packTargetAction(raw: string): Promise<ActionResult<{ code: string; stage: string; senderName: string; countryVi: string; packVideos: number }>> {
  return safe(async () => {
    const o = await orders.getOrderDetail(asActor(await getDb(), await requireLegacyStaff()), String(raw ?? "").trim());
    if (!o) throw new ServiceError("Mã QR không phải mã đơn trong hệ thống.");
    if (["dispatched", "completed", "cancelled"].includes(o.stage)) throw new ServiceError(`Đơn ${o.code} đã đóng (${o.stage === "cancelled" ? "đã hủy" : "đã gửi"}), không quay thêm.`);
    return { code: o.code, stage: o.stage, senderName: o.sender.name, countryVi: o.country.nameVi, packVideos: o.media.filter((m) => m.step === "pack" && m.kind === "video").length };
  });
}

export async function openIncidentAction(code: string, type: string, reason: string): Promise<ActionResult> {
  return safe(async () => {
    await orders.openIncident(await getDb(), await requireLegacyStaff(), code, String(type), String(reason));
    return null;
  });
}
