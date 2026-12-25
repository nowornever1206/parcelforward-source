"use server";

import { cookies, headers } from "next/headers";
import { logout } from "@/server/auth";
import { ServiceError } from "@/server/audit";
import { loginWithLimit } from "@/server/c/accounts";
import { getDb } from "@/server/db";
import { clientKey } from "@/server/clientKey";
import { STAFF_COOKIE, clearCustomerProfileCookie, clearStaffCookie, homeFor, setStaffCookie, totpSetupPath } from "@/server/session";
import { safe, type ActionResult } from "./result";

export async function loginAction(email: string, password: string, otp?: string, remember?: boolean): Promise<ActionResult<{ home: string; needOtp?: boolean }>> {
  return safe(async () => {
    try {
      const db = await getDb();
      const ua = (await headers()).get("user-agent") ?? "";
      const { token, user, expiresAt, needsTotp } = await loginWithLimit(db, String(email), String(password), otp === undefined ? undefined : String(otp), remember, await clientKey(), ua);
      // Revoke any previous session cookie on shared devices before issuing the new one.
      const jar = await cookies();
      const prev = jar.get(STAFF_COOKIE)?.value;
      if (prev) await logout(db, prev).catch(() => undefined);
      await setStaffCookie(token, expiresAt, remember !== false);
      // Unit 10a: owner / manager / partner without two-step sign-in go straight to its setup.
      return { home: needsTotp ? totpSetupPath(user) : homeFor(user) };
    } catch (err) {
      // Right password, two-step sign-in on: the form asks for the 6-digit code and sends everything again.
      if (err instanceof ServiceError && err.code === "otp_required") return { home: "", needOtp: true };
      throw err;
    }
  });
}

export async function logoutAction(): Promise<ActionResult> {
  return safe(async () => {
    const jar = await cookies();
    await logout(await getDb(), jar.get(STAFF_COOKIE)?.value);
    await clearStaffCookie();
    await clearCustomerProfileCookie();
    return null;
  });
}
