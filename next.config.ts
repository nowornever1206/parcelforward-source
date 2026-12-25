import type { NextConfig } from "next";

// Browser protections for every page and file. The script CSP with a per-request nonce is in src/proxy.ts (unit 10a);
// what matters here: no other site may frame our pages (a customer link framed to trick a click on
// "Đồng ý báo giá"), no sniffing of uploaded files as HTML, and the customer link (a secret in the
// URL) is never sent to another site as a referrer. Camera and microphone: only our own pages
// (photos and videos of goods); location is never used.
const SECURITY_HEADERS = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "same-origin" },
  { key: "Permissions-Policy", value: "camera=(self), microphone=(self), geolocation=(), payment=(), usb=()" },
  // HTTPS only from the first visit on (audit 21/11/2026). Browsers ignore it over plain http (localhost).
  { key: "Strict-Transport-Security", value: "max-age=31536000" },
];

const nextConfig: NextConfig = {
  // No "X-Powered-By: Next.js" header: it only tells an attacker which framework to target (ZAP 10037).
  poweredByHeader: false,
  cacheComponents: true,
  partialPrefetching: true,
  // PGlite ships WebAssembly and data files; load it from node_modules instead of bundling it.
  serverExternalPackages: ["@electric-sql/pglite"],
  experimental: {
    serverActions: {
      bodySizeLimit: "2mb",
    },
  },
  // Unit 01 (owner, 05/12/2026): the legacy single-warehouse screens are retired. Their code stays, but every
  // URL goes to the matching consolidation page before any legacy page or layout runs. Temporary (307) so it can be undone.
  async redirects() {
    // A customer (no staff session) who still has the old "create order" address lands on tracking instead of sign-in.
    // Unit 10a: this rule keys on the pf_session cookie name, so the staff cookie keeps that name (no __Host- rename).
    const customer = { source: "/ship/:path*", missing: [{ type: "cookie" as const, key: "pf_session" }], destination: "/track", permanent: false };
    const done = { source: "/ship/done/:code", destination: "/track/:code", permanent: false };
    return [done, customer, ...[
      ["/wh", "/ops"], ["/wh/scan", "/ops/scan"], ["/wh/pack", "/ops/boxes"], ["/wh/orders", "/ops/orders"], ["/wh/orders/:code", "/ops/orders/:code"], ["/wh/:path*", "/ops"],
      ["/admin", "/ops"], ["/admin/orders", "/ops/orders"], ["/admin/orders/:code", "/ops/orders/:code"], ["/admin/customers", "/ops/orders"],
      ["/admin/pricing", "/ops/bang-gia"], ["/admin/settings", "/ops/settings"], ["/admin/staff", "/ops/accounts"], ["/admin/:path*", "/ops"],
      ["/ship/:path*", "/ops/orders"],
    ].map(([source, destination]) => ({ source, destination, permanent: false }))];
  },
  async headers() {
    return [
      { source: "/:path*", headers: SECURITY_HEADERS },
      {
        source: "/sw.js",
        headers: [
          ...SECURITY_HEADERS,
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
        ],
      },
    ];
  },
};

export default nextConfig;
