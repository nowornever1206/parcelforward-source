// @vitest-environment node
import { describe, expect, test } from "vitest";
import { clientKeyFrom, groupIp } from "@/server/clientKey";

// Audit 21/11/2026: headers the client can write must not decide which address a guessing limit counts.
const h = (o: Record<string, string>) => new Headers(o);

describe("client address for guessing limits", () => {
  test("behind Caddy: a client-written X-Real-IP or CF-Connecting-IP is ignored; the last X-Forwarded-For hop counts", () => {
    const req = h({ "x-real-ip": "1.1.1.1", "cf-connecting-ip": "2.2.2.2", "x-forwarded-for": "9.9.9.9, 203.0.113.7" });
    expect(clientKeyFrom(req, {})).toBe("203.0.113.7");
  });
  test("on Vercel the platform header is used", () => {
    expect(clientKeyFrom(h({ "x-vercel-forwarded-for": "198.51.100.4", "x-forwarded-for": "1.1.1.1" }), { VERCEL: "1" })).toBe("198.51.100.4");
  });
  test("behind Cloudflare only when the env file says so", () => {
    const req = h({ "cf-connecting-ip": "198.51.100.9", "x-forwarded-for": "172.70.1.1" });
    expect(clientKeyFrom(req, { CLIENT_IP_HEADER: "CF-Connecting-IP" })).toBe("198.51.100.9");
    expect(clientKeyFrom(req, {})).toBe("172.70.1.1");
  });
  test("no header at all", () => {
    expect(clientKeyFrom(h({}), {})).toBe("unknown");
  });
  test("unit 10a: IPv6 counts per /64, IPv4-mapped IPv6 as the IPv4", () => {
    expect(groupIp("2001:db8:1:2:aaaa::1")).toBe("2001:db8:1:2::/64");
    expect(groupIp("2001:0db8:0001:0002:ffff:1:2:3")).toBe("2001:db8:1:2::/64");
    expect(groupIp("[2001:db8::5]:443")).toBe("2001:db8:0:0::/64");
    expect(groupIp("fe80::1%eth0")).toBe("fe80:0:0:0::/64");
    expect(groupIp("::ffff:203.0.113.7")).toBe("203.0.113.7");
    expect(groupIp("203.0.113.7")).toBe("203.0.113.7");
    expect(clientKeyFrom(h({ "x-forwarded-for": "2001:db8:1:2:3:4:5:6" }), {})).toBe("2001:db8:1:2::/64");
  });
});
