import { randomUUID } from "node:crypto";
import type { StaffActor } from "../audit";
import type { Queryable } from "../db";

// Owner-only customer PII policy: only the system owner (admin) may view plaintext customer
// identity/contact details (sender/receiver names, phones, street addresses, foreign city/postcode).
// All agency roles (manager, staff, driver) operate strictly by order/parcel/box codes and route/province.

export const HIDDEN_PII = "Đã ẩn (chỉ chủ hệ thống)";
export const HIDDEN_SHORT = "Đã ẩn";

const PII_AUDIT_FIELDS = new Set([
  "sender_name",
  "sender_phone",
  "sender_address",
  "receiver_name",
  "receiver_phone",
  "receiver_address",
  "receiver_city",
  "receiver_postcode",
  "declared_note",
  "items",
]);

type Change = { field: string; from: unknown; to: unknown };

// Before a list of changes goes into the audit log: the values of customer-detail fields move to c_pii_history
// (erasable), and the audit entry keeps the field name, a placeholder and a reference (audit 21/11/2026).
export async function setPiiAside<T extends Change>(tx: Queryable, orderCode: string, changes: T[]): Promise<(T & { ref?: string })[]> {
  const out: (T & { ref?: string })[] = [];
  for (const c of changes) {
    if (!PII_AUDIT_FIELDS.has(c.field)) { out.push(c); continue; }
    const ref = randomUUID();
    await tx.query("insert into c_pii_history (ref, order_code, field, from_value, to_value) values ($1,$2,$3,$4,$5)", [
      ref, orderCode, c.field, JSON.stringify(c.from ?? null), JSON.stringify(c.to ?? null),
    ]);
    out.push({ ...c, from: c.from == null ? null : HIDDEN_SHORT, to: c.to == null ? null : HIDDEN_SHORT, ref });
  }
  return out;
}

// For the owner's order history: put the values back from c_pii_history (gone after an erase).
export async function restorePiiRefs(q: Queryable, details: Record<string, unknown>[]): Promise<void> {
  const refs: string[] = [];
  for (const d of details) for (const c of (Array.isArray(d.changes) ? d.changes : []) as { ref?: unknown }[]) if (typeof c?.ref === "string") refs.push(c.ref);
  if (!refs.length) return;
  const rows = (await q.query<{ ref: string; from_value: unknown; to_value: unknown }>("select ref, from_value, to_value from c_pii_history where ref = any($1::text[])", [refs])).rows;
  const byRef = new Map(rows.map((r) => [r.ref, r]));
  for (const d of details) {
    if (!Array.isArray(d.changes)) continue;
    d.changes = (d.changes as Record<string, unknown>[]).map((c) => {
      const r = typeof c?.ref === "string" ? byRef.get(c.ref) : undefined;
      return r ? { ...c, from: r.from_value, to: r.to_value } : c;
    });
  }
}

export function isOwner(a: StaffActor): boolean {
  return a.role === "admin";
}

export function redactAuditDetail(
  detail: Record<string, unknown>,
  owner: boolean,
  options: { blind?: boolean; action?: string } = {},
): Record<string, unknown> {
  if (owner) return detail;
  // Blind count: hide declared counts/items from warehouse staff while checking.
  if (options.blind && options.action === "c.order.declared") return {};
  if (!Array.isArray(detail.changes)) return detail;

  const redactedChanges = detail.changes.map((entry) => {
    if (!entry || typeof entry !== "object") return entry;
    const rec = entry as Record<string, unknown>;
    const field = String(rec.field ?? "");
    if (!PII_AUDIT_FIELDS.has(field)) return rec;
    return {
      ...rec,
      from: rec.from == null ? null : HIDDEN_SHORT,
      to: rec.to == null ? null : HIDDEN_SHORT,
    };
  });
  return { ...detail, changes: redactedChanges };
}
