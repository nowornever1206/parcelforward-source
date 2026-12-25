import { execFile } from "node:child_process";
import { join } from "node:path";
import { ServiceError, type Actor } from "../audit";
import { getSettings, num, type Queryable, asActor } from "../db";
import { staffSeesSql } from "./assign";
import { n, staff } from "./core";

// Unit 17: packing suggestion. The calculation runs in the Rust program `packer/` (one JSON request on stdin,
// one answer on stdout). It gets order codes, parcel counts and grams only, and its answer is checked here before
// anyone sees it. Advice only: nothing is written, and a failure never blocks manual packing.

export type PackOrder = { code: string; parcels: number; grams: number };
export type SuggestedBox = { kg: number; overweight: boolean; items: { code: string; parcels: number }[] };
export type Suggestion = { maxKg: number; boxes: SuggestedBox[]; noWeight: number };
/** Sends the request text to the program and resolves with what it printed. Replaced in tests. */
export type PackRunner = (input: string) => Promise<string>;

const MAX_ORDERS = 2000;
const FAILED = () => new ServiceError("Chưa gợi ý được. Bạn vẫn đóng thùng như bình thường.", "pack_unavailable");

// shortcut: one process start per request (a few ms), move to a long-running service above about 10 requests a second.
const runPacker: PackRunner = (input) => new Promise((resolve, reject) => {
  const bin = process.env.PACKER_BIN || join(/*turbopackIgnore: true*/ process.cwd(), "packer", "target", "release", process.platform === "win32" ? "packer.exe" : "packer");
  const child = execFile(bin, [], { timeout: 2000, maxBuffer: 1024 * 1024, windowsHide: true }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
  // A program that is missing or exits early must not take the app down with an unhandled EPIPE.
  child.stdin?.on("error", () => undefined);
  child.stdin?.end(input);
});

const isInt = (v: unknown, min: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= min;

/** The program's answer, or null when it is not a complete and legal packing of exactly these orders. */
export function checkAnswer(orders: PackOrder[], maxGrams: number, raw: string): SuggestedBox[] | null {
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return null; }
  const list = (parsed as { boxes?: unknown } | null)?.boxes;
  if (!Array.isArray(list)) return null;
  const want = new Map(orders.map((o) => [o.code, o.parcels]));
  const placed = new Map<string, number>();
  let grams = 0;
  const boxes: SuggestedBox[] = [];
  for (const b of list as { grams?: unknown; overweight?: unknown; items?: unknown }[]) {
    if (!b || !isInt(b.grams, 1) || typeof b.overweight !== "boolean" || !Array.isArray(b.items) || !b.items.length) return null;
    const items: SuggestedBox["items"] = [];
    for (const i of b.items as { code?: unknown; parcels?: unknown }[]) {
      if (!i || typeof i.code !== "string" || !want.has(i.code) || !isInt(i.parcels, 1)) return null;
      placed.set(i.code, (placed.get(i.code) ?? 0) + i.parcels);
      items.push({ code: i.code, parcels: i.parcels });
    }
    // Over the limit is legal only for one parcel that is too heavy on its own.
    if (b.overweight ? items.length !== 1 || items[0].parcels !== 1 || b.grams <= maxGrams : b.grams > maxGrams) return null;
    grams += b.grams;
    boxes.push({ kg: b.grams / 1000, overweight: b.overweight, items });
  }
  if (placed.size !== want.size || orders.some((o) => placed.get(o.code) !== o.parcels)) return null;
  if (grams !== orders.reduce((t, o) => t + o.grams, 0)) return null;
  return boxes;
}

/** Fewest boxes for the checked orders of the actor's agency on one route that still have parcels outside a box. */
export async function suggestBoxes(q: Queryable, actor: Actor, routeId: number, runner: PackRunner = runPacker): Promise<Suggestion> {
  q = asActor(q, actor);
  // Same roles as createBox: the people who pack. The owner has no single agency to pack for.
  const a = staff(actor, ["staff", "manager"]);
  if (!Number.isInteger(routeId) || routeId <= 0) throw new ServiceError("Tuyến không hợp lệ.");
  const maxKg = num(await getSettings(q), "c_box_max_kg");
  const maxGrams = Math.round(maxKg * 1000);
  const args: unknown[] = [a.agencyId, routeId];
  let mine = "";
  if (a.role === "staff") { args.push(a.id); mine = ` and ${staffSeesSql("$3")}`; }
  const { rows } = await q.query<Record<string, unknown>>(
    `select o.code, o.checked_parcels, o.checked_weight_kg,
       coalesce((select sum(i.parcels) from c_box_items i where i.order_code = o.code), 0)::int as boxed
     from c_orders o
     where o.agency_id = $1 and o.route_id = $2 and o.status in ('checked','boxed')${mine}
     order by o.code limit ${MAX_ORDERS + 1}`, args,
  );
  if (rows.length > MAX_ORDERS) throw new ServiceError("Có hơn 2.000 đơn chờ đóng thùng trên tuyến này. Hãy đóng bớt rồi gợi ý lại.");

  const orders: PackOrder[] = [];
  let noWeight = 0;
  for (const r of rows) {
    const checked = n(r.checked_parcels);
    const open = checked - n(r.boxed);
    if (!(open > 0)) continue;
    const kg = n(r.checked_weight_kg);
    if (!(kg > 0)) { noWeight++; continue; }
    // No per-parcel weight is stored: each parcel is taken as an equal share of the order's checked weight.
    orders.push({ code: String(r.code), parcels: open, grams: Math.max(1, Math.round((kg * 1000 * open) / checked)) });
  }
  if (!orders.length) return { maxKg, boxes: [], noWeight };

  let out: string;
  try {
    out = await runner(JSON.stringify({ maxGrams, orders }));
  } catch (e) {
    const err = e as { code?: unknown; signal?: unknown };
    console.warn(`[pack] program failed: ${String(err.code ?? err.signal ?? "error")}`);
    throw FAILED();
  }
  const boxes = checkAnswer(orders, maxGrams, out);
  if (!boxes) {
    console.warn("[pack] answer refused");
    throw FAILED();
  }
  return { maxKg, boxes, noWeight };
}
