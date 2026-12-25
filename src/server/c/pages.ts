import { ServiceError, type StaffActor } from "../audit";
import { type Db, asActor } from "../db";
import { ellieCostForOrder } from "../pricing/calc";
import { agencyStaff } from "./assign";
import { custodyChain } from "./custody";
import { listAgencies, notifications, slaAlerts, statusCounts } from "./dashboard";
import { myPendingHandovers, parcelsHeldBy } from "./handover";
import { logOrderView, orderDetail, pendingPiiChange, pickupQueue, transferredOrderSummary } from "./orders";

// Unit 04: what the two busiest screens read, sent together so each costs few sequential round trips (test-plan
// T2, tests/integration/cache-paging-04.test.ts). Every function called keeps its own role and scope checks.

export async function dashboardData(db: Db, user: StaffActor) {
  db = asActor(db, user);
  const [notes, pending, counts, sla, held, toPick] = await Promise.all([
    notifications(db, user, 15),
    myPendingHandovers(db, user),
    statusCounts(db, user),
    user.role === "driver" ? [] : slaAlerts(db, user),
    user.role === "driver" && user.agencyId ? parcelsHeldBy(db, user) : [],
    user.role === "driver" ? pickupQueue(db, user) : [],
  ]);
  return { notes, pending, counts, sla, held, toPick };
}

// A refusal (not found, not allowed) shows as "missing"; a database fault is thrown, never shown as "not found".
const soft = <T>(fallback: T) => (e: unknown): T => {
  if (e instanceof ServiceError) return fallback;
  throw e;
};

/** null when the order does not exist or is outside the user's scope; `summary` only for the origin agency's
 *  manager of an order transferred away (unit 09). */
export async function orderPageData(db: Db, user: StaffActor, code: string) {
  db = asActor(db, user);
  const o = await orderDetail(db, user, code).catch(soft(null));
  if (!o) {
    const summary = user.role === "manager" ? await transferredOrderSummary(db, user, code).catch(soft(null)) : null;
    return summary ? { summary } : null;
  }
  const manages = user.role === "manager" || user.role === "admin";
  const [, chain, agencies, ellie, staff, piiPending] = await Promise.all([
    logOrderView(db, user, o.code),
    custodyChain(db, user, o.code).catch(soft([])),
    o.canTransfer ? listAgencies(db) : [],
    o.canQuote && user.role !== "driver" ? ellieCostForOrder(db, user, o.code).catch(soft(null)) : null,
    manages ? agencyStaff(db, user, o.code) : [],
    manages ? pendingPiiChange(db, user, o.code) : null,
  ]);
  const transferTargets = agencies.filter((ag) => ag.active && ag.code !== o.agency.code).map((ag) => ({ id: ag.id, name: `${ag.code} · ${ag.name}` }));
  return { o, chain, transferTargets, ellie, staff, piiPending };
}
