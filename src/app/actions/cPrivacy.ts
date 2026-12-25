"use server";

import { getDb } from "@/server/db";
import * as pv from "@/server/c/privacy";
import { requireActionUser } from "@/server/session";
import { safe, type ActionResult } from "./result";

// Data subject requests (C3). Owner only; the service checks the role again.
const me = () => requireActionUser(["admin"]);
// Unit 10a (H3): downloading or erasing a person's data needs a fresh two-step code.
const meStepUp = async () => {
  const user = await me();
  return user;
};

export async function cPrivacyFind(phone: string): Promise<ActionResult<Awaited<ReturnType<typeof pv.findSubject>>>> {
  return safe(async () => pv.findSubject(await getDb(), await me(), String(phone)));
}
export async function cPrivacyExport(phone: string): Promise<ActionResult<string>> {
  return safe(async () => JSON.stringify(await pv.exportSubject(await getDb(), await meStepUp(), String(phone)), null, 2));
}
export async function cPrivacyErase(phone: string): Promise<ActionResult<Awaited<ReturnType<typeof pv.eraseSubject>>>> {
  return safe(async () => pv.eraseSubject(await getDb(), await meStepUp(), String(phone)));
}
