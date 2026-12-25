import { type Queryable, asActor } from "./db";

// staff = warehouse staff, admin = system owner, manager = agency manager, driver, partner = transfer partner.
export type Role = "staff" | "admin" | "manager" | "driver" | "partner";
// agencyCode: filled by the session lookup, for display only (scope checks use agencyId).
export type StaffActor = { type: "staff"; id: number; name: string; role: Role; agencyId?: number | null; agencyCode?: string | null };
// via "owner_regen": the browser was trusted after the owner issued a new link, so "Khách" may be the owner (unit 10a, M5).
export type CustomerActor = { type: "customer"; orderCode: string; method: string; via?: "owner_regen" };
export type Actor = StaffActor | CustomerActor | { type: "system" };

// A user-facing error: the message is safe to show on screen.
export class ServiceError extends Error {
  constructor(message: string, readonly code: string = "invalid") {
    super(message);
    this.name = "ServiceError";
  }
}

// Append-only audit trail (N-03). Customer actions store the order code and the verification
// method only, never a network address (N-03 e).
export async function audit(
  q: Queryable,
  actor: Actor,
  action: string,
  orderCode: string | null,
  outcome: "success" | "failure",
  detail: Record<string, unknown> = {},
): Promise<void> {
  q = asActor(q, actor);
  const actorId = actor.type === "staff" ? actor.id : null;
  const label = actor.type === "staff" ? actor.name : actor.type === "customer" ? "Khách" : "Hệ thống";
  const extra = actor.type === "customer" ? { ...detail, method: actor.method, ...(actor.via ? { via: actor.via } : {}) } : detail;
  await q.query(
    "insert into audit_log (actor_type, actor_id, actor_label, order_code, action, outcome, detail) values ($1,$2,$3,$4,$5,$6,$7)",
    [actor.type, actorId, label, orderCode, action, outcome, JSON.stringify(extra)],
  );
}

export function requireRole(actor: Actor, roles: Role[]): StaffActor {
  if (actor.type !== "staff" || !roles.includes(actor.role)) {
    throw new ServiceError("Bạn không có quyền làm thao tác này.", "forbidden");
  }
  return actor;
}
