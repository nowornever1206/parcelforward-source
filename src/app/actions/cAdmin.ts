"use server";

import { cookies } from "next/headers";
import { getDb } from "@/server/db";
import * as acc from "@/server/c/accounts";
import * as asg from "@/server/c/assign";
import * as cust from "@/server/c/customers";
import * as rt from "@/server/c/routes";
import * as st from "@/server/c/settings";
import { STAFF_COOKIE, requireActionUser } from "@/server/session";
import { safe, type ActionResult } from "./result";

// Owner / manager administration of the consolidation area (routes, settings, order assignment).
// The signed-in account always comes from the session cookie.

const me = () => requireActionUser(["admin", "manager", "staff", "driver", "partner"]);
// Unit 10a (H3): owner-only changes to accounts and settings need a fresh two-step code.
const ownerStepUp = async () => {
  const user = await requireActionUser(["admin"]);
  return user;
};

export async function cCreateRoute(input: { code: string; name: string; ratePerKgVnd: number; divisor: number }): Promise<ActionResult> {
  return safe(async () => { await rt.createRoute(await getDb(), await me(), { ...input, ratePerKgVnd: Number(input.ratePerKgVnd), divisor: Number(input.divisor) }); return null; });
}
export async function cUpdateRoute(id: number, input: { name: string; ratePerKgVnd: number; divisor: number; destProvinces?: string[] }): Promise<ActionResult> {
  return safe(async () => { await rt.updateRoute(await getDb(), await me(), Number(id), { ...input, ratePerKgVnd: Number(input.ratePerKgVnd), divisor: Number(input.divisor) }); return null; });
}
export async function cSaveSettings(values: Record<string, string>): Promise<ActionResult> {
  return safe(async () => { await st.saveConsolidationSettings(await getDb(), await ownerStepUp(), Object.fromEntries(Object.entries(values).map(([k, v]) => [String(k), String(v)]))); return null; });
}
export async function cAssignOrder(code: string, userId: number | null): Promise<ActionResult> {
  return safe(async () => { await asg.assignOrder(await getDb(), await me(), String(code), userId === null ? null : Number(userId)); return null; });
}
export async function cSetRouteActive(id: number, active: boolean): Promise<ActionResult> {
  return safe(async () => { await rt.setRouteActive(await getDb(), await me(), Number(id), Boolean(active)); return null; });
}

// Accounts (H3.5).
export async function cChangeOwnPassword(current: string, next: string): Promise<ActionResult> {
  return safe(async () => {
    const jar = await cookies();
    const keepToken = jar.get(STAFF_COOKIE)?.value;
    await acc.changeOwnPassword(await getDb(), await requireActionUser(["admin", "manager", "staff", "driver", "partner"], { totpSetup: true }), String(current), String(next), keepToken);
    return null;
  });
}
export async function cResetPassword(id: number, password: string): Promise<ActionResult> {
  return safe(async () => { await acc.resetPassword(await getDb(), await ownerStepUp(), Number(id), String(password)); return null; });
}
export async function cSetAccountActive(id: number, active: boolean): Promise<ActionResult> {
  return safe(async () => { await acc.setAccountActive(await getDb(), await ownerStepUp(), Number(id), Boolean(active)); return null; });
}
export async function cSaveAgencyRate(input: { routeId: number; ratePerKgVnd: number; minFeeVnd?: number; agencyId?: number }): Promise<ActionResult> {
  return safe(async () => { await cust.saveAgencyRate(await getDb(), await me(), input); return null; });
}
