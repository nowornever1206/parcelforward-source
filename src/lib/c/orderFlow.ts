// The one place that says which order status may follow which (security review 20/11/2026).
// Before, each step guarded itself with its own `if`, and the function that writes the status accepted any
// value: one forgotten `if` in a later change would open a silent shortcut (e.g. "declared" straight to
// "delivered"). Now setOrderStatus refuses any move not listed here, inside the same database statement.
//
// "blocked" is the hard stop (missing parcel, count mismatch, missing box, wrong seal): it resumes to the
// step it interrupted (blocked_next), or the order is cancelled.

export const ORDER_STATUSES = [
  "draft", "declared", "picked_up", "received", "checking", "blocked", "checked", "boxed", "in_trip", "handed", "delivered", "refused", "cancelled",
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const ORDER_FLOW: Record<OrderStatus, readonly OrderStatus[]> = {
  draft: ["declared", "cancelled"],
  declared: ["picked_up", "received", "blocked", "cancelled"], // driver pickup, or counter drop-off
  picked_up: ["received", "blocked", "cancelled"],
  received: ["checking", "blocked", "cancelled"],
  checking: ["checked", "blocked", "cancelled"],
  blocked: ["picked_up", "received", "checking", "checked", "boxed", "in_trip", "handed", "cancelled"], // back to where it stopped
  checked: ["boxed", "blocked", "cancelled"],
  boxed: ["checked", "in_trip", "blocked", "cancelled"], // checked: taken out of an open box again
  in_trip: ["handed", "boxed", "blocked", "cancelled"],
  handed: ["delivered", "refused", "blocked"], // handed to the partner or to Ellie
  delivered: [],
  refused: [],
  cancelled: [],
};

export const TERMINAL: readonly OrderStatus[] = ["delivered", "refused", "cancelled"];

export function canMove(from: string, to: string): boolean {
  return (ORDER_FLOW as Record<string, readonly string[]>)[from]?.includes(to) ?? false;
}

// Every status a move into `to` may start from.
export function allowedFrom(to: string): OrderStatus[] {
  return ORDER_STATUSES.filter((s) => canMove(s, to));
}
