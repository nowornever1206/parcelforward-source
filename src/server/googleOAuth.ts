import { createHash, randomBytes } from "node:crypto";
import type { GoogleProfile } from "./c/customerAuth";

// Customer sign-in with Google (owner decision 12/12/2026): OAuth 2.0 authorization code + PKCE, no library.
// The ID token comes straight from Google's token endpoint over TLS in exchange for our client secret, so its
// claims are checked (issuer, audience, expiry, verified email) without fetching Google's signing keys
// (Google's OpenID guide allows this for tokens received directly from the token endpoint).
// Env: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET; DOMAIN (the public host behind Caddy) builds the redirect URI.

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_STATE_COOKIE = "pf_gg";
export const CALLBACK_PATH = "/api/auth/google/callback";

export function googleConfig(env: Record<string, string | undefined> = process.env) {
  const clientId = env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim();
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

/** The address customers see: https://DOMAIN on the VPS (the app itself listens on 127.0.0.1), else the request's own. */
export function publicOrigin(requestUrl: string, env: Record<string, string | undefined> = process.env): string {
  const d = env.DOMAIN?.trim();
  return d ? `https://${d}` : new URL(requestUrl).origin;
}

/** Only a path on this site: no other host, no "//evil", no backslash tricks. */
export function safeNext(next: string | null | undefined): string {
  const v = String(next ?? "");
  return /^\/(?![/\\])[^\s\\]{0,300}$/.test(v) ? v : "/don-cua-toi";
}

const b64url = (b: Buffer) => b.toString("base64url");

export function newAuthRequest(clientId: string, redirectUri: string) {
  const state = b64url(randomBytes(24));
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const url = new URL(AUTH_URL);
  url.search = new URLSearchParams({
    client_id: clientId, redirect_uri: redirectUri, response_type: "code", scope: "openid email profile",
    state, code_challenge: challenge, code_challenge_method: "S256", prompt: "select_account",
  }).toString();
  return { url: url.toString(), state, verifier };
}

/** Checks the ID token's claims; throws on anything off. Exported for the unit test. */
export function profileFromIdToken(idToken: string, clientId: string, nowSec = Math.floor(Date.now() / 1000)): GoogleProfile {
  const part = String(idToken).split(".")[1];
  if (!part) throw new Error("google: no id token");
  const c = JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as Record<string, unknown>;
  if (c.iss !== "https://accounts.google.com" && c.iss !== "accounts.google.com") throw new Error("google: issuer");
  if (c.aud !== clientId) throw new Error("google: audience");
  if (typeof c.exp !== "number" || c.exp < nowSec) throw new Error("google: expired");
  if (c.email_verified !== true || typeof c.email !== "string" || typeof c.sub !== "string" || !c.sub) throw new Error("google: email not verified");
  return { sub: c.sub, email: c.email, name: typeof c.name === "string" ? c.name : undefined };
}

export async function exchangeCode(cfg: { clientId: string; clientSecret: string }, code: string, verifier: string, redirectUri: string): Promise<GoogleProfile> {
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code, client_id: cfg.clientId, client_secret: cfg.clientSecret, redirect_uri: redirectUri, grant_type: "authorization_code", code_verifier: verifier }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`google: token endpoint ${res.status}`);
  const body = (await res.json()) as { id_token?: string };
  return profileFromIdToken(body.id_token ?? "", cfg.clientId);
}
