import { NextResponse, type NextRequest } from "next/server";
import { googleSignIn } from "@/server/c/customerAuth";
import { getDb } from "@/server/db";
import { isThrowawayE2E } from "@/server/envCheck";
import { CALLBACK_PATH, GOOGLE_STATE_COOKIE, googleConfig, newAuthRequest, publicOrigin, safeNext } from "@/server/googleOAuth";
import { CUSTOMER_SESSION_COOKIE, secure } from "@/server/session";

// Customer "Đăng nhập bằng Google": sends the browser to Google with a one-time state and PKCE verifier.
export async function GET(request: NextRequest) {
  const origin = publicOrigin(request.url);
  const next = safeNext(request.nextUrl.searchParams.get("next"));

  // Test-only: the throw-away local E2E server (no DATABASE_URL, E2E_TEST_SEEDS=1) signs in a made-up Google account.
  const fake = request.nextUrl.searchParams.get("fake");
  if (fake && isThrowawayE2E(process.env)) {
    const s = await googleSignIn(await getDb(), { sub: `fake:${fake}`, email: fake });
    const res = NextResponse.redirect(new URL(next, origin));
    res.cookies.set(CUSTOMER_SESSION_COOKIE, s.token, { httpOnly: true, sameSite: "lax", secure, path: "/", expires: s.expiresAt });
    return res;
  }

  const cfg = googleConfig();
  if (!cfg) return new NextResponse("Đăng nhập Google chưa được cấu hình. Liên hệ đại lý.", { status: 503, headers: { "content-type": "text/plain; charset=utf-8" } });
  const a = newAuthRequest(cfg.clientId, origin + CALLBACK_PATH);
  const res = NextResponse.redirect(a.url);
  res.cookies.set(GOOGLE_STATE_COOKIE, JSON.stringify({ state: a.state, verifier: a.verifier, next }), { httpOnly: true, sameSite: "lax", secure, path: "/api/auth/google", maxAge: 600 });
  return res;
}
