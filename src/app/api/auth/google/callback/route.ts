import { NextResponse, type NextRequest } from "next/server";
import { googleSignIn } from "@/server/c/customerAuth";
import { safeEqual } from "@/server/crypto";
import { getDb } from "@/server/db";
import { CALLBACK_PATH, GOOGLE_STATE_COOKIE, exchangeCode, googleConfig, publicOrigin, safeNext } from "@/server/googleOAuth";
import { logError } from "@/server/log";
import { CUSTOMER_SESSION_COOKIE, secure } from "@/server/session";

// Google sends the customer back here with a one-time code; the state must match the cookie set by /start.
export async function GET(request: NextRequest) {
  const origin = publicOrigin(request.url);
  let saved: { state?: string; verifier?: string; next?: string } = {};
  try {
    saved = JSON.parse(request.cookies.get(GOOGLE_STATE_COOKIE)?.value ?? "{}") ?? {}; // "null" parses to null
  } catch { /* a broken cookie is a failed sign-in below */ }
  const next = safeNext(saved.next);
  const fail = () => {
    const res = NextResponse.redirect(new URL("/don-cua-toi?gg=loi", origin));
    res.cookies.delete({ name: GOOGLE_STATE_COOKIE, path: "/api/auth/google" });
    return res;
  };
  const p = request.nextUrl.searchParams;
  const code = p.get("code");
  const state = p.get("state") ?? "";
  const cfg = googleConfig();
  if (!cfg || !code || !saved.state || !saved.verifier || !safeEqual(state, saved.state)) return fail();
  try {
    const profile = await exchangeCode(cfg, code, saved.verifier, origin + CALLBACK_PATH);
    const s = await googleSignIn(await getDb(), profile);
    const res = NextResponse.redirect(new URL(next, origin));
    res.cookies.delete({ name: GOOGLE_STATE_COOKIE, path: "/api/auth/google" });
    res.cookies.set(CUSTOMER_SESSION_COOKIE, s.token, { httpOnly: true, sameSite: "lax", secure, path: "/", expires: s.expiresAt });
    return res;
  } catch (err) {
    logError("auth/google-callback", err);
    return fail();
  }
}
