import { ServiceError, type Actor } from "../audit";
import { sha256 } from "../crypto";
import { type Queryable, asActor, asSystem } from "../db";
import { logError } from "../log";
import { staff, type Notice } from "./core";

// Unit 07: Web Push, a best-effort copy of a few in-app notifications. Off when the VAPID env is missing.

const PUSH_KINDS = new Set(["blocked", "sla", "pickup_ready", "released", "box_released"]);
const PUSH_ROLES = ["admin", "manager", "staff", "driver"] as const;

export function pushConfig(): { publicKey: string; privateKey: string; subject: string } | null {
  const publicKey = process.env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = process.env.VAPID_PRIVATE_KEY?.trim();
  const subject = process.env.VAPID_SUBJECT?.trim();
  return publicKey && privateKey && subject ? { publicKey, privateKey, subject } : null;
}

export type PushPayload = { title: string; body: string; url: string };

// Built from the kind and the subject code only, never from the notification text (it can hold free notes):
// no customer data reaches a lock screen, whatever the role.
export function pushPayload(kind: string, subject: string | null | undefined): PushPayload {
  const s = subject ?? "";
  const order = `/ops/orders/${encodeURIComponent(s)}`;
  const ho = /^HO:(\d+)$/.exec(s);
  if (kind === "sla" && ho) return { title: "Bàn giao quá hạn", body: `Bàn giao #${ho[1]} chờ xác nhận quá lâu.`, url: `/ops/handovers/${ho[1]}` };
  if (kind === "sla") return { title: "Quá hạn xử lý", body: `Đơn ${s} dừng quá lâu ở một bước.`, url: order };
  if (kind === "blocked") return { title: "Đơn bị chặn", body: `Đơn ${s} bị chặn, cần xử lý.`, url: order };
  if (kind === "pickup_ready") return { title: "Đơn chờ lấy hàng", body: `Đơn ${s} chờ tài xế lấy.`, url: order };
  if (kind === "released") return { title: "Đơn hết bị chặn", body: `Đơn ${s} làm tiếp được.`, url: order };
  if (kind === "box_released") return { title: "Thùng hết bị giữ", body: `Thùng ${s} làm tiếp được.`, url: `/ops/boxes/${encodeURIComponent(s)}` };
  return { title: "Harmony", body: "Có thông báo mới.", url: "/ops" };
}

// The server posts to the endpoint, so only the browsers' push services are accepted (no request forgery).
const PUSH_HOST = /(^|\.)(fcm\.googleapis\.com|android\.googleapis\.com|push\.apple\.com|push\.services\.mozilla\.com|notify\.windows\.com)$/;
const KEY = /^[A-Za-z0-9_-]{16,200}={0,2}$/;

export type PushSubscriptionInput = { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } | null };

function endpointOk(v: unknown): string {
  if (typeof v !== "string" || v.length > 1000) throw new ServiceError("Đăng ký thông báo không hợp lệ.");
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    throw new ServiceError("Đăng ký thông báo không hợp lệ.");
  }
  if (u.protocol !== "https:" || !PUSH_HOST.test(u.hostname)) throw new ServiceError("Đăng ký thông báo không hợp lệ.");
  return v;
}

// Saves this browser for the signed-in user, tied to the current session (`token` from the cookie).
export async function savePushSubscription(q: Queryable, actor: Actor, token: string | undefined, sub: PushSubscriptionInput) {
  q = asActor(q, actor);
  const a = staff(actor, [...PUSH_ROLES]);
  if (!pushConfig()) throw new ServiceError("Thông báo đẩy chưa được bật trên máy chủ.");
  const endpoint = endpointOk(sub?.endpoint);
  const p256dh = sub?.keys?.p256dh;
  const auth = sub?.keys?.auth;
  if (typeof p256dh !== "string" || typeof auth !== "string" || !KEY.test(p256dh) || !KEY.test(auth)) throw new ServiceError("Đăng ký thông báo không hợp lệ.");
  const { rows } = await q.query(
    `insert into c_push_subscriptions (endpoint, user_id, session_hash, p256dh, auth)
     select $1, s.user_id, s.token_hash, $4, $5 from sessions s where s.token_hash = $2 and s.user_id = $3
     on conflict (endpoint) do update set user_id = excluded.user_id, session_hash = excluded.session_hash, p256dh = excluded.p256dh, auth = excluded.auth, created_at = now()
     returning 1`,
    [endpoint, sha256(token ?? ""), a.id, p256dh, auth],
  );
  if (!rows.length) throw new ServiceError("Phiên đăng nhập đã hết. Đăng nhập lại.");
}

export async function deletePushSubscription(q: Queryable, actor: Actor, endpoint: unknown) {
  q = asActor(q, actor);
  const a = staff(actor, [...PUSH_ROLES]);
  if (typeof endpoint !== "string" || endpoint.length > 1000) return;
  await q.query("delete from c_push_subscriptions where endpoint = $1 and user_id = $2", [endpoint, a.id]);
}

export async function pushOnHere(q: Queryable, actor: Actor, endpoint: unknown): Promise<boolean> {
  q = asActor(q, actor);
  const a = staff(actor, [...PUSH_ROLES]);
  if (typeof endpoint !== "string" || endpoint.length > 1000) return false;
  return (await q.query("select 1 from c_push_subscriptions where endpoint = $1 and user_id = $2", [endpoint, a.id])).rows.length > 0;
}

// Sends one push per device for the pushable notices. Never throws: the action that made them has committed.
// Recipients mirror who reads the row: its user; else the agency's managers; else the owner accounts.
export async function sendPush(q: Queryable, notices: Notice[]): Promise<void> {
  try {
    const cfg = pushConfig();
    const list = notices.filter((x) => PUSH_KINDS.has(x.kind));
    if (!cfg || !list.length) return;
    // Delivery after commit reads other accounts' devices: system context (unit 10b).
    const { rows } = await asSystem(q).query<{ i: number; endpoint: string; p256dh: string; auth: string }>(
      `select t.i, p.endpoint, p.p256dh, p.auth
         from unnest($1::int[], $2::int[]) with ordinality as t(user_id, agency_id, i)
         join staff_users u on u.active and case
           when t.user_id is not null then u.id = t.user_id
           when t.agency_id is not null then u.role = 'manager' and u.agency_id = t.agency_id
           else u.role = 'admin' end
         join c_push_subscriptions p on p.user_id = u.id
         join sessions s on s.token_hash = p.session_hash and s.expires_at > now()`,
      [list.map((x) => x.userId ?? null), list.map((x) => (x.userId ? null : (x.agencyId ?? null)))],
    );
    const byDevice = new Map<string, { sub: { endpoint: string; keys: { p256dh: string; auth: string } }; items: Set<number> }>();
    for (const r of rows) {
      const d = byDevice.get(r.endpoint) ?? { sub: { endpoint: r.endpoint, keys: { p256dh: r.p256dh, auth: r.auth } }, items: new Set<number>() };
      d.items.add(Number(r.i));
      byDevice.set(r.endpoint, d);
    }
    if (!byDevice.size) return;
    const webpush = await import("web-push");
    await Promise.allSettled(
      [...byDevice.values()].map(async ({ sub, items }) => {
        const one = items.size === 1 ? list[[...items][0] - 1] : null;
        const payload = one ? pushPayload(one.kind, one.subject) : { title: "Harmony", body: `${items.size} thông báo mới.`, url: "/ops" };
        try {
          await webpush.sendNotification(sub, JSON.stringify(payload), {
            vapidDetails: { subject: cfg.subject, publicKey: cfg.publicKey, privateKey: cfg.privateKey },
            TTL: 12 * 3600,
            timeout: 5000,
          });
        } catch (err) {
          const status = (err as { statusCode?: number }).statusCode;
          if (status === 404 || status === 410) await asSystem(q).query("delete from c_push_subscriptions where endpoint = $1", [sub.endpoint]);
          else logError("push.send", err);
        }
      }),
    );
  } catch (err) {
    logError("push", err);
  }
}
