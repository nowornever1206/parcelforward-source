// Harmony PWA Service Worker (v2 - EGM Hardened)
// Strategy:
//  - Static Next.js build assets (/_next/static/*), icons & manifest: Cache-First with LRU cap (80 entries)
//    so old deploy chunks never exhaust mobile storage or trigger iOS IndexedDB eviction!
//  - HTML navigations: Network-First with HTTP 503 offline fallback page (never caching private PII pages).
//  - /api/* & Server Actions (POST): NEVER cached — always live network or handled by client OfflineSyncBar.

const CACHE = "pf-shell-v2";
const MAX_STATIC_ENTRIES = 80;
const STATIC_URLS = ["/manifest.webmanifest", "/icon.svg", "/icons/icon-192.png", "/icons/icon-512.png"];

async function trimStaticCache(cache) {
  const keys = await cache.keys();
  if (keys.length <= MAX_STATIC_ENTRIES) return;
  const excess = keys.length - MAX_STATIC_ENTRIES;
  const keep = new Set(STATIC_URLS.map((u) => new URL(u, self.location.origin).href));
  let removed = 0;
  for (const key of keys) {
    if (removed >= excess) break;
    if (keep.has(key.url)) continue;
    await cache.delete(key);
    removed += 1;
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(STATIC_URLS)).catch(() => undefined),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))),
    ),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/")) return;

  // Cache-first for immutable hashed static assets, brand icons, and PWA manifest
  if (
    url.pathname.startsWith("/_next/static/") ||
    url.pathname.startsWith("/icons/") ||
    url.pathname === "/icon.svg" ||
    url.pathname === "/manifest.webmanifest"
  ) {
    event.respondWith(
      caches.match(req).then((hit) => {
        if (hit) return hit;
        return fetch(req).then((res) => {
          if (res.ok) {
            const copy = res.clone();
            void caches.open(CACHE).then(async (c) => {
              await c.put(req, copy);
              await trimStaticCache(c);
            });
          }
          return res;
        });
      }),
    );
    return;
  }

  // Network-first for navigation with a clean HTTP 503 offline fallback page
  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req).catch(() =>
        new Response(
          `<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Harmony — Đang mất sóng</title><style>body{font-family:system-ui,sans-serif;background:#013c58;color:#fff;margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;text-align:center}.card{max-width:420px;background:#012d42;border:1px solid rgba(168,232,249,.28);border-radius:16px;padding:24px}h1{font-size:20px;margin:0 0 10px;color:#ffd35b}p{font-size:15px;line-height:1.5;color:#d4f2fc}button{margin-top:14px;min-height:44px;padding:0 20px;border:0;border-radius:10px;background:#f5a201;color:#2b1d00;font-weight:700;font-size:15px;cursor:pointer}</style></head><body><div class="card"><h1>Đang mất kết nối mạng</h1><p>Các lượt quét và ảnh đã lưu tạm trên điện thoại vẫn còn nguyên trong bộ nhớ đệm. Khi có sóng trở lại, bấm tải lại để hệ thống tự động đồng bộ.</p><button onclick="location.reload()">Thử kết nối lại</button></div></body></html>`,
          { status: 503, headers: { "Content-Type": "text/html; charset=utf-8" } },
        ),
      ),
    );
  }
});

// Unit 07: Web Push. Payload is { title, body, url } with no customer data; only same-origin paths are opened.
self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  const url = typeof data.url === "string" && data.url.startsWith("/") && !data.url.startsWith("//") ? data.url : "/ops";
  event.waitUntil(
    self.registration.showNotification(typeof data.title === "string" ? data.title : "Harmony", {
      body: typeof data.body === "string" ? data.body : "Có thông báo mới.",
      icon: "/icons/icon-192.png",
      badge: "/icons/icon-192.png",
      lang: "vi",
      data: { url },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || "/ops", self.location.origin);
  if (target.origin !== self.location.origin) return;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      const open = list.find((c) => new URL(c.url).origin === self.location.origin);
      if (open) return open.focus().then((c) => (c ? c.navigate(target.href) : self.clients.openWindow(target.href)));
      return self.clients.openWindow(target.href);
    }),
  );
});
