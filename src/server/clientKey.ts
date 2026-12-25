import { headers } from "next/headers";

// Who is asking, for the guessing limits (wrong customer links, sign-in, new requests).
//
// Audit 21/11/2026: this used to trust X-Real-IP / CF-Connecting-IP / x-vercel-forwarded-for whenever present. On
// the VPS, Caddy passes those through from the client untouched, so anyone could send a new value per request
// and never hit a limit (or aim the limit at someone else). Now only a header the deployment's own proxy is
// known to overwrite is read:
//  - Vercel (VERCEL=1, set by the platform): x-vercel-forwarded-for.
//  - CLIENT_IP_HEADER set in the env file: that header (e.g. cf-connecting-ip when the domain is proxied by
//    Cloudflare; then also allow only Cloudflare's addresses to reach the server, or the header can be faked).
//  - Otherwise (Caddy, deploy/Caddyfile.template): the LAST X-Forwarded-For entry, which Caddy itself appends
//    with the address it saw; anything the client wrote is earlier in the list.
export async function clientKey(): Promise<string> {
  return clientKeyFrom(await headers(), process.env);
}

export function clientKeyFrom(h: Pick<Headers, "get">, env: Record<string, string | undefined>): string {
  const named = env.VERCEL === "1" ? "x-vercel-forwarded-for" : env.CLIENT_IP_HEADER?.trim().toLowerCase();
  if (named) {
    const v = h.get(named)?.split(",")[0]?.trim();
    if (v) return groupIp(v);
  }
  const xff = h.get("x-forwarded-for");
  if (xff) {
    const parts = xff.split(",").map((s) => s.trim()).filter(Boolean);
    if (parts.length) return groupIp(parts[parts.length - 1]);
  }
  return "unknown";
}

// Unit 10a (M1): one IPv6 subscriber usually holds a whole /64, so a guesser could take a new address per try.
// IPv6 counts by its first 64 bits ("2001:db8:1:2::/64"); IPv4-mapped IPv6 ("::ffff:1.2.3.4") counts as the IPv4.
export function groupIp(raw: string): string {
  const ip = raw.replace(/^\[|\](:\d+)?$/g, "").split("%")[0].toLowerCase();
  if (!ip.includes(":")) return ip;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ip);
  if (mapped) return mapped[1];
  const [head, tail] = ip.split("::");
  const left = head ? head.split(":") : [];
  const right = tail === undefined ? [] : tail ? tail.split(":") : [];
  const groups = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return ip;
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}
