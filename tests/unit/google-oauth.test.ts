import { describe, expect, it } from "vitest";
import { newAuthRequest, profileFromIdToken, publicOrigin, safeNext } from "@/server/googleOAuth";

const token = (claims: Record<string, unknown>) => `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s`;
const ok = { iss: "https://accounts.google.com", aud: "cid", exp: 2000, email: "an@gmail.com", email_verified: true, sub: "123", name: "An" };

describe("Google sign-in helpers", () => {
  it("accepts a token for us, refuses anything off", () => {
    expect(profileFromIdToken(token(ok), "cid", 1000)).toEqual({ sub: "123", email: "an@gmail.com", name: "An" });
    expect(() => profileFromIdToken(token({ ...ok, aud: "other" }), "cid", 1000)).toThrow(/audience/);
    expect(() => profileFromIdToken(token({ ...ok, iss: "https://evil.example" }), "cid", 1000)).toThrow(/issuer/);
    expect(() => profileFromIdToken(token(ok), "cid", 3000)).toThrow(/expired/);
    expect(() => profileFromIdToken(token({ ...ok, email_verified: false }), "cid", 1000)).toThrow(/verified/);
    expect(() => profileFromIdToken("garbage", "cid", 1000)).toThrow();
  });

  it("sends the browser back only to a path on this site", () => {
    expect(safeNext("/k/abc_DEF-1")).toBe("/k/abc_DEF-1");
    for (const bad of ["//evil.com", "/\\evil.com", "https://evil.com", "", null, "javascript:alert(1)", "/a b"]) expect(safeNext(bad)).toBe("/don-cua-toi");
  });

  it("builds a PKCE request and the public origin", () => {
    const a = newAuthRequest("cid", "https://x.test/api/auth/google/callback");
    const u = new URL(a.url);
    expect(u.searchParams.get("code_challenge_method")).toBe("S256");
    expect(u.searchParams.get("state")).toBe(a.state);
    expect(u.searchParams.get("code_challenge")).not.toBe(a.verifier);
    expect(publicOrigin("http://127.0.0.1:3000/x", { DOMAIN: "pf.example.vn" })).toBe("https://pf.example.vn");
    expect(publicOrigin("http://localhost:3111/x", {})).toBe("http://localhost:3111");
  });
});
