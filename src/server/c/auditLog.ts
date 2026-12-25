import type { Actor } from "../audit";
import { type Queryable, asActor } from "../db";
import { iso, n, staff } from "./core";

// Unit 10a (M6): the owner's audit screen. Filters: account, action (prefix, e.g. "c.report"), Vietnam days. 50 a page.
// Details are shown as stored: customer values were already moved out (c_pii_history), terms kept as keyed hashes.
export const AUDIT_PAGE_SIZE = 50;
export type AuditFilter = { userId?: number; action?: string; from?: string; to?: string; page?: number };
const DAY = /^\d{4}-\d{2}-\d{2}$/;
// The shape alone let 2026-02-30 through to the database, which failed the whole page (red team 17/12/2026).
const realDay = (d: string) => { const t = new Date(`${d}T00:00:00Z`); return DAY.test(d) && !Number.isNaN(+t) && t.toISOString().startsWith(d); };

export async function auditLogPage(q: Queryable, actor: Actor, f: AuditFilter = {}) {
  q = asActor(q, actor);
  staff(actor, ["admin"]);
  const page = Math.min(10_000, Math.max(1, Math.trunc(Number(f.page)) || 1));
  const where: string[] = [];
  const args: unknown[] = [];
  const add = (sql: string, v: unknown) => { args.push(v); where.push(sql.replace("?", `$${args.length}`)); };
  if (f.userId && Number.isInteger(Number(f.userId))) add("actor_id = ?", Number(f.userId));
  const action = String(f.action ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 60);
  if (action) add("action like ?", `${action.replace(/[\\%_]/g, "\\$&")}%`);
  if (f.from && realDay(f.from)) add("at >= (?::date::timestamp at time zone 'Asia/Ho_Chi_Minh')", f.from);
  if (f.to && realDay(f.to)) add("at < ((?::date + 1)::timestamp at time zone 'Asia/Ho_Chi_Minh')", f.to);
  args.push(AUDIT_PAGE_SIZE + 1, (page - 1) * AUDIT_PAGE_SIZE);
  const { rows } = await q.query<{ id: string; at: unknown; actor_type: string; actor_id: number | null; actor_label: string | null; order_code: string | null; action: string; outcome: string; detail: unknown }>(
    `select id, at, actor_type, actor_id, actor_label, order_code, action, outcome, detail from audit_log
     ${where.length ? `where ${where.join(" and ")}` : ""} order by at desc, id desc limit $${args.length - 1} offset $${args.length}`,
    args,
  );
  return {
    page,
    hasMore: rows.length > AUDIT_PAGE_SIZE,
    rows: rows.slice(0, AUDIT_PAGE_SIZE).map((r) => ({
      id: String(r.id), at: iso(r.at), who: r.actor_label ?? r.actor_type, userId: r.actor_id === null ? null : n(r.actor_id),
      orderCode: r.order_code, action: r.action, outcome: r.outcome, detail: JSON.stringify(r.detail ?? {}).slice(0, 300),
    })),
  };
}
