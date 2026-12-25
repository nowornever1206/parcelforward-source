import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { ServiceError, type Role, type StaffActor } from "./audit";
import { customerCodeFromToken, customerProfileFromToken, customerProfileToken, sessionForToken } from "./auth";
import { getDb } from "./db";
import { linkDeviceCookieName } from "./c/linkDevice";

export const STAFF_COOKIE = "pf_session";
export const CUSTOMER_COOKIE = "pf_track";
export const CUSTOMER_PROFILE_COOKIE = "pf_cust";

export const secure = process.env.NODE_ENV === "production" && process.env.INSECURE_COOKIES !== "1";

// For pages that read the database without reading cookies: marks the render as per-request so the
// build never opens the database while prerendering.
export async function readDb() {
  await connection();
  return getDb();
}

// Session checks compare against the current time, so they always run per request (never in a
// prerender or partial prefetch).
// React cache(): the layout and the page of one request share a single lookup. It lives for one request
// (one user's cookies) only, so it never serves one person's session to another.
const currentSession = cache(async () => {
  await connection();
  const jar = await cookies();
  return sessionForToken(await getDb(), jar.get(STAFF_COOKIE)?.value);
});

// Unit 10a (H2): an owner / manager / partner without two-step sign-in counts as signed out everywhere (API routes
// answer 401) except the setup page and its actions, which pass { totpSetup: true }.
export const currentUser = cache(async (): Promise<StaffActor | null> => {
  const s = await currentSession();
  return s && !s.needsTotp ? s.user : null;
});

export const TOTP_SETUP_MESSAGE = "Bật xác thực 2 bước trước khi dùng hệ thống (trang Đổi mật khẩu).";
export function totpSetupPath(user: StaffActor): string {
  return user.role === "partner" ? "/partner/password" : "/ops/password";
}

type Gate = { totpSetup?: true };

// For pages and layouts: send people without the right role to the sign-in page.
export async function requirePageUser(roles: Role[], gate: Gate = {}): Promise<StaffActor> {
  const s = await currentSession();
  if (!s) redirect("/login");
  if (!roles.includes(s.user.role)) redirect(homeFor(s.user));
  if (s.needsTotp && !gate.totpSetup) redirect(totpSetupPath(s.user));
  return s.user;
}

// For server actions and route handlers.
export async function requireActionUser(roles: Role[], gate: Gate = {}): Promise<StaffActor> {
  const s = await currentSession();
  if (!s) throw new ServiceError("Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại.", "auth");
  if (!roles.includes(s.user.role)) throw new ServiceError("Bạn không có quyền làm thao tác này.", "forbidden");
  if (s.needsTotp && !gate.totpSetup) throw new ServiceError(TOTP_SETUP_MESSAGE, "totp_setup");
  return s.user;
}

export async function staffToken(): Promise<string | undefined> {
  return (await cookies()).get(STAFF_COOKIE)?.value;
}

// Legacy single-warehouse routes (/wh/*, /api/media/*): allow ONLY system owner (admin) or
// non-agency legacy warehouse staff (agencyId === null). Consolidation agency staff are blocked.
export async function requireLegacyWarehousePage(): Promise<StaffActor> {
  const user = await requirePageUser(["staff", "admin"]);
  if (user.role === "staff" && user.agencyId !== null) redirect("/ops");
  return user;
}

export async function requireLegacyWarehouseAction(): Promise<StaffActor> {
  const user = await requireActionUser(["staff", "admin"]);
  if (user.role === "staff" && user.agencyId !== null) {
    throw new ServiceError("Bạn không có quyền làm thao tác này.", "forbidden");
  }
  return user;
}

export async function setStaffCookie(token: string, expiresAt: Date, persistent = true) {
  const jar = await cookies();
  jar.set(STAFF_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure,
    path: "/",
    ...(persistent ? { expires: expiresAt } : {}),
  });
}

export async function clearStaffCookie() {
  const jar = await cookies();
  jar.delete(STAFF_COOKIE);
  jar.delete({ name: ORDER_FILTER_COOKIE, path: "/ops" });
}

// Unit 03: the order-list search term (may be a phone or a name) lives in this cookie, never in the URL.
// Scoped to /ops, http-only, 30 minutes, and cleared on logout (shared devices).
export const ORDER_FILTER_COOKIE = "pf_q";
export const orderFilterCookieOptions = { httpOnly: true, sameSite: "lax" as const, secure, path: "/ops", maxAge: 30 * 60 };

export async function orderFilter(): Promise<string> {
  const jar = await cookies();
  return (jar.get(ORDER_FILTER_COOKIE)?.value ?? "").slice(0, 100);
}


export async function setCustomerCookie(token: string) {
  const jar = await cookies();
  jar.set(CUSTOMER_COOKIE, token, { httpOnly: true, sameSite: "lax", secure, path: "/", maxAge: 120 * 60 });
}

// The order this browser has proven access to (code + sender phone, or it created the order).
export async function customerOrderCode(): Promise<string | null> {
  await connection();
  const jar = await cookies();
  return customerCodeFromToken(jar.get(CUSTOMER_COOKIE)?.value);
}

export async function setCustomerProfileCookie(customerId: number, version = 1) {
  const jar = await cookies();
  jar.set(CUSTOMER_PROFILE_COOKIE, customerProfileToken(customerId, version), {
    httpOnly: true,
    sameSite: "lax",
    secure,
    path: "/",
    maxAge: 180 * 86400,
  });
}

// Trusted browser for one order's customer link (see src/server/c/linkDevice.ts).
export async function linkDeviceCookie(orderCode: string): Promise<string | null> {
  await connection();
  const jar = await cookies();
  return jar.get(linkDeviceCookieName(orderCode))?.value ?? null;
}

export async function setLinkDeviceCookie(orderCode: string, secret: string) {
  const jar = await cookies();
  jar.set(linkDeviceCookieName(orderCode), secret, { httpOnly: true, sameSite: "lax", secure, path: "/", maxAge: 180 * 86400 });
}

// Customer account session (owner decision 12/12/2026, src/server/c/customerAuth.ts).
export const CUSTOMER_SESSION_COOKIE = "pf_khach";
export async function customerSessionToken(): Promise<string | null> {
  await connection();
  return (await cookies()).get(CUSTOMER_SESSION_COOKIE)?.value ?? null;
}
export async function clearCustomerSessionCookie() {
  (await cookies()).delete(CUSTOMER_SESSION_COOKIE);
}

export async function clearCustomerProfileCookie() {
  const jar = await cookies();
  jar.delete(CUSTOMER_PROFILE_COOKIE);
}

export async function verifiedCustomerProfile(): Promise<{ id: number; version: number } | null> {
  await connection();
  const jar = await cookies();
  return customerProfileFromToken(jar.get(CUSTOMER_PROFILE_COOKIE)?.value);
}

// Where each role lands after signing in. Agency staff work in the consolidation area (/ops).
// The legacy /admin and /wh screens are retired (unit 01).
export function homeFor(user: StaffActor): string {
  return user.role === "partner" ? "/partner" : "/ops";
}
