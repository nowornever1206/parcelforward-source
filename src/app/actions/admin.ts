"use server";

import * as adminSvc from "@/server/admin";
import { getDb } from "@/server/db";
import * as orders from "@/server/orders";
import { requireActionUser } from "@/server/session";
import { safe, type ActionResult } from "./result";

// Audit 2026-12-06: these retired /admin actions are still callable, so they take the same fresh two-step code as /ops.
const adminUser = async () => {
  const user = await requireActionUser(["admin"]);
  return user;
};

export async function paymentAction(code: string, input: { amountVnd: number; method: string; reference: string; kind: "payment" | "adjustment"; reason: string }): Promise<ActionResult> {
  return safe(async () => {
    await orders.recordPayment(await getDb(), await adminUser(), code, {
      amountVnd: Math.round(Number(input.amountVnd)),
      method: String(input.method),
      reference: String(input.reference ?? ""),
      kind: input.kind === "adjustment" ? "adjustment" : "payment",
      reason: String(input.reason ?? ""),
    });
    return null;
  });
}

export async function closeIncidentAction(code: string, id: number, resolution: string): Promise<ActionResult> {
  return safe(async () => {
    await orders.closeIncident(await getDb(), await adminUser(), code, Number(id), String(resolution));
    return null;
  });
}

export async function reopenIncidentAction(code: string, id: number, reason: string): Promise<ActionResult> {
  return safe(async () => {
    await orders.reopenIncident(await getDb(), await adminUser(), code, Number(id), String(reason));
    return null;
  });
}

export async function cancelAction(code: string, reason: string): Promise<ActionResult> {
  return safe(async () => {
    await orders.cancelOrder(await getDb(), await adminUser(), code, String(reason));
    return null;
  });
}

export async function completeAction(code: string): Promise<ActionResult> {
  return safe(async () => {
    await orders.completeOrder(await getDb(), await adminUser(), code);
    return null;
  });
}

export async function reopenAction(code: string, reason: string): Promise<ActionResult> {
  return safe(async () => {
    await orders.reopenProcessing(await getDb(), await adminUser(), code, String(reason));
    return null;
  });
}

export async function verifyConfirmationAction(code: string): Promise<ActionResult> {
  return safe(async () => {
    await orders.verifyConfirmation(await getDb(), await adminUser(), code);
    return null;
  });
}

export async function deleteMediaAction(id: string, reason: string): Promise<ActionResult> {
  return safe(async () => {
    await orders.deleteMedia(await getDb(), await adminUser(), String(id), String(reason));
    return null;
  });
}

export async function saveCountryAction(c: { code: string; nameVi: string; nameEn: string; active: boolean; minPriceVnd: number }): Promise<ActionResult> {
  return safe(async () => {
    await adminSvc.saveCountry(await getDb(), await adminUser(), { ...c, minPriceVnd: Math.round(Number(c.minPriceVnd)), active: Boolean(c.active) });
    return null;
  });
}

export async function saveTiersAction(countryCode: string, tiers: { fromHalfKg: number; toHalfKg: number | null; perKgVnd: number }[]): Promise<ActionResult> {
  return safe(async () => {
    await adminSvc.saveTiers(await getDb(), await adminUser(), String(countryCode), tiers.map((t) => ({
      fromHalfKg: Number(t.fromHalfKg), toHalfKg: t.toHalfKg === null ? null : Number(t.toHalfKg), perKgVnd: Math.round(Number(t.perKgVnd)),
    })));
    return null;
  });
}

export async function saveSettingsAction(values: Record<string, string>): Promise<ActionResult> {
  return safe(async () => {
    await adminSvc.saveSettings(await getDb(), await adminUser(), values);
    return null;
  });
}

export async function saveCategoryAction(c: { id?: number; nameVi: string; nameEn: string; active: boolean }): Promise<ActionResult> {
  return safe(async () => {
    await adminSvc.saveCategory(await getDb(), await adminUser(), c);
    return null;
  });
}

// Unit 10a: the retired /admin/staff actions are gone (they skipped step-up); accounts live in /ops/accounts.
