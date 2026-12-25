"use server";

import { cookies } from "next/headers";
import { getDb } from "@/server/db";
import * as push from "@/server/c/push";
import { STAFF_COOKIE, requireActionUser } from "@/server/session";
import { safe, type ActionResult } from "./result";

// Unit 07: Web Push on/off for this device.
const me = () => requireActionUser(["admin", "manager", "staff", "driver"]);

export async function cPushSubscribe(sub: push.PushSubscriptionInput): Promise<ActionResult> {
  return safe(async () => {
    const token = (await cookies()).get(STAFF_COOKIE)?.value;
    await push.savePushSubscription(await getDb(), await me(), token, sub);
    return null;
  });
}
export async function cPushUnsubscribe(endpoint: string): Promise<ActionResult> {
  return safe(async () => { await push.deletePushSubscription(await getDb(), await me(), endpoint); return null; });
}
export async function cPushStatus(endpoint: string): Promise<ActionResult<boolean>> {
  return safe(async () => push.pushOnHere(await getDb(), await me(), endpoint));
}
