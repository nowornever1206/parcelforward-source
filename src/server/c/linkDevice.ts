import { normalizeVnPhone } from "@/lib/phone";
import { ServiceError, type Actor } from "../audit";
import { randomToken, sha256 } from "../crypto";
import type { Db, Queryable } from "../db";
import { run } from "./core";

// Audit 21/11/2026 (critical): agency staff create the order and send the customer link, so they keep it. With
// it they could read the customer's details that their own screens hide (owner-only PII), accept the quote and
// terms, and rewrite the receiver after pickup, all logged as "Khách". Now, once the customer has declared, the
// link opens in full only on a device the customer used:
//  - the browser that sent the first declaration (unless it is a signed-in staff browser), or
//  - a browser where someone typed the receiver's phone number the customer declared (staff never see it).
// Other browsers see progress only. LINK_VERIFY_MAX_FAILS wrong numbers lock this until the system owner
// issues a new link (regenerateLink clears devices and the counter).
//
// `device` on the customer functions: the raw cookie value, or null when the browser has none. Every web entry
// point (pages, server actions, upload route) passes one of the two. `undefined` means an internal caller
// (tests, scripts) and skips the check.

export const LINK_VERIFY_MAX_FAILS = 5;
export const linkDeviceCookieName = (orderCode: string) => `pf_dev_${orderCode.replace(/[^A-Za-z0-9-]/g, "")}`;
export const LINK_DEVICE_NEEDED = "Đơn đã khai báo. Để xem chi tiết hoặc thao tác, mở link trên máy bạn đã dùng để khai, hoặc xác nhận số điện thoại người nhận.";

export type LinkDevice = string | null | undefined;

// ownerRegen (unit 10a, M5): the owner issued the current link (regenerateLink) and this browser was trusted after
// that (or the order is not declared yet, when the link alone opens it). The owner sees the receiver phone, so
// such a "customer" may be the owner: customer actions from it are audited with via "owner_regen".
async function linkDeviceCheck(q: Queryable, code: string, device: LinkDevice): Promise<{ trusted: boolean; ownerRegen: boolean }> {
  if (device === undefined) return { trusted: true, ownerRegen: false };
  const o = (await q.query<{ declared_at: unknown; regen: boolean }>("select declared_at, link_owner_regen_at is not null as regen from c_orders where code = $1", [code])).rows[0];
  if (!o) return { trusted: false, ownerRegen: false };
  if (o.declared_at === null) return { trusted: true, ownerRegen: o.regen }; // before the first declaration the link is the only key there is
  if (!device || device.length > 100) return { trusted: false, ownerRegen: false };
  const d = (await q.query<{ owner_regen: boolean }>("select owner_regen from c_link_devices where order_code = $1 and secret_hash = $2", [code, sha256(device)])).rows[0];
  return { trusted: Boolean(d), ownerRegen: Boolean(d?.owner_regen) };
}

export async function linkDeviceTrusted(q: Queryable, code: string, device: LinkDevice): Promise<boolean> {
  return (await linkDeviceCheck(q, code, device)).trusted;
}

/** Refuses an untrusted browser; marks the customer actor `via: "owner_regen"` when the browser came after an owner-issued link. */
export async function requireLinkDevice(q: Queryable, code: string, device: LinkDevice, actor?: Actor) {
  const c = await linkDeviceCheck(q, code, device);
  if (!c.trusted) throw new ServiceError(LINK_DEVICE_NEEDED, "device");
  if (c.ownerRegen && actor?.type === "customer") actor.via = "owner_regen";
}

// Returns the raw secret to put in the HttpOnly cookie; only its hash is stored.
export async function bindLinkDevice(tx: Queryable, code: string, via: "declare" | "verify"): Promise<string> {
  const secret = randomToken(24);
  await tx.query(
    "insert into c_link_devices (secret_hash, order_code, via, owner_regen) select $1, $2, $3, link_owner_regen_at is not null from c_orders where code = $2",
    [sha256(secret), code, via],
  );
  return secret;
}

export async function clearLinkDevices(tx: Queryable, code: string) {
  await tx.query("delete from c_link_devices where order_code = $1", [code]);
  await tx.query("update c_orders set link_verify_fails = 0 where code = $1", [code]);
}

// Digits only, +84 / 84 written as 0 (so "+84 909 123 456" matches "0909123456"; foreign numbers compare by digits).
const phoneKey = (p: string) => normalizeVnPhone(p);

// A new device proves it is the customer's by typing the receiver's phone number from the declaration.
export async function verifyLinkDevice(db: Db, code: string, receiverPhone: string): Promise<{ secret: string }> {
  const actor: Actor = { type: "customer", orderCode: code, method: "link" };
  const typed = String(receiverPhone ?? "").slice(0, 40);
  const r = await run(db, actor, "c.link.device_verified", code, async (tx) => {
    const o = (await tx.query<{ declared_at: unknown; receiver_phone: string | null; link_verify_fails: number }>(
      "select declared_at, receiver_phone, link_verify_fails from c_orders where code = $1 for update", [code],
    )).rows[0];
    if (!o || o.declared_at === null || !o.receiver_phone) return { ok: false as const, locked: false, left: 0 };
    if (Number(o.link_verify_fails) >= LINK_VERIFY_MAX_FAILS) return { ok: false as const, locked: true, left: 0 };
    if (!typed.trim() || phoneKey(typed) !== phoneKey(o.receiver_phone)) {
      const fails = Number(o.link_verify_fails) + 1;
      await tx.query("update c_orders set link_verify_fails = $2 where code = $1", [code, fails]);
      return { ok: false as const, locked: fails >= LINK_VERIFY_MAX_FAILS, left: LINK_VERIFY_MAX_FAILS - fails };
    }
    await tx.query("update c_orders set link_verify_fails = 0 where code = $1", [code]);
    return { ok: true as const, secret: await bindLinkDevice(tx, code, "verify") };
  }, (x) => (x.ok ? { ok: true } : { ok: false, locked: x.locked }));
  if (r.ok) return { secret: r.secret };
  if (r.locked) throw new ServiceError("Nhập sai quá nhiều lần. Liên hệ đại lý để chủ hệ thống cấp link mới.", "locked");
  throw new ServiceError(`Số điện thoại người nhận không khớp. Còn ${r.left} lần thử.`);
}
