"use server";

import QRCode from "qrcode";
import { getDb } from "@/server/db";
import * as ts from "@/server/c/twostep";
import { requireActionUser, staffToken } from "@/server/session";
import { safe, type ActionResult } from "./result";

// Unit 10a: these run on the setup page, so an account that still has to turn two-step sign-in on may call them.
const me = () => requireActionUser(["admin", "manager", "partner"], { totpSetup: true });

export async function cStartTotp(): Promise<ActionResult<{ secret: string; qr: string }>> {
  return safe(async () => {
    const r = await ts.startTotp(await getDb(), await me());
    return { secret: r.secret, qr: await QRCode.toString(r.uri, { type: "svg", margin: 1 }) };
  });
}
export async function cConfirmTotp(code: string): Promise<ActionResult> {
  return safe(async () => {
    await ts.confirmTotp(await getDb(), await me(), String(code), await staffToken());
    return null;
  });
}
export async function cDisableTotp(code: string): Promise<ActionResult> {
  return safe(async () => { await ts.disableTotp(await getDb(), await me(), String(code), await staffToken()); return null; });
}
export async function cResetTotp(userId: number): Promise<ActionResult> {
  return safe(async () => {
    const user = await requireActionUser(["admin"]);
    await ts.resetTotp(await getDb(), user, Number(userId));
    return null;
  });
}
// Step-up (unit 10a, H3): a fresh code for this session, then the screen retries the action.
export async function cStepUp(code: string): Promise<ActionResult> {
  return safe(async () => {
    await ts.stepUp(await getDb(), await requireActionUser(["admin", "manager", "partner"]), await staffToken(), String(code));
    return null;
  });
}
export async function cRevokeOtherSessions(): Promise<ActionResult<{ count: number }>> {
  return safe(async () => ts.revokeOtherSessions(await getDb(), await requireActionUser(["admin", "manager", "staff", "driver", "partner"]), await staffToken()));
}
