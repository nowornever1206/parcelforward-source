import { ServiceError, type Actor } from "../audit";
import { type Db, type Queryable, asActor } from "../db";
import { MAX_VND, NOT_FOUND, clean, n, run, staff } from "./core";
import { isVnProvince } from "@/lib/vnProvinces";

// Routes and the consolidation price (plan H1.1). Owner only. Freight is written to the agency ledger
// when a box is loaded onto a trip, using the route's price at that moment, so changing a price here
// never touches freight already recorded: only boxes loaded afterwards use the new price.

export type RouteRow = { id: number; code: string; name: string; divisor: number; ratePerKgVnd: number; rateIsSample: boolean; active: boolean; kind: "domestic" | "international"; destProvinces: string[] };
/** destProvinces (domestic): the provinces this route delivers to; empty = every province (owner decision 13/12/2026). */
export type RouteInput = { name: string; ratePerKgVnd: number; divisor: number; destProvinces?: string[] };

const row = (r: Record<string, unknown>): RouteRow => ({
  id: n(r.id), code: String(r.code), name: String(r.name), divisor: n(r.divisor), ratePerKgVnd: n(r.rate_per_kg_vnd), rateIsSample: Boolean(r.rate_is_sample), active: Boolean(r.active),
  kind: r.kind === "international" ? "international" : "domestic", destProvinces: (r.dest_provinces as string[] | null) ?? [],
});

function validate(input: RouteInput): RouteInput {
  const name = clean(input.name, 120);
  if (!name) throw new ServiceError("Nhập tên tuyến.");
  const rate = Number(input.ratePerKgVnd);
  // Floor: "30.000" read as 30 once billed every box 1000x too low (audit 2026-12-06); ledger rows cannot be edited.
  if (!Number.isInteger(rate) || rate < 1000 || rate > MAX_VND) throw new ServiceError("Giá gom phải là số nguyên VND từ 1.000 đến 2 tỷ mỗi kg.");
  const divisor = Number(input.divisor);
  if (!Number.isInteger(divisor) || divisor < 1000) throw new ServiceError("Số chia thể tích phải là số nguyên từ 1000 trở lên.");
  const dest = [...new Set((input.destProvinces ?? []).map((p) => String(p).trim()))];
  if (dest.some((p) => !isVnProvince(p))) throw new ServiceError("Tỉnh nhận phải nằm trong danh sách 34 tỉnh/thành.");
  return { name, ratePerKgVnd: rate, divisor, destProvinces: dest.sort((a, b) => a.localeCompare(b, "vi")) };
}

export async function listAllRoutes(q: Queryable, actor: Actor): Promise<RouteRow[]> {
  q = asActor(q, actor);
  staff(actor, ["admin"]);
  return (await q.query<Record<string, unknown>>("select * from routes order by active desc, code")).rows.map(row);
}

export async function createRoute(db: Db, actor: Actor, input: RouteInput & { code: string }) {
  db = asActor(db, actor);
  const a = staff(actor, ["admin"]);
  const code = clean(input.code, 20).toUpperCase();
  if (!/^[A-Z0-9-]{2,20}$/.test(code)) throw new ServiceError("Mã tuyến gồm 2–20 ký tự chữ, số hoặc dấu gạch ngang.");
  const v = validate(input);
  return run(db, a, "c.route.created", null, async (tx) => {
    if ((await tx.query("select 1 from routes where code = $1", [code])).rows.length) throw new ServiceError("Mã tuyến đã có.");
    const { rows } = await tx.query<{ id: number }>(
      "insert into routes (code, name, divisor, rate_per_kg_vnd, rate_is_sample, dest_provinces) values ($1,$2,$3,$4,false,$5) returning id",
      [code, v.name, v.divisor, v.ratePerKgVnd, v.destProvinces],
    );
    return { id: n(rows[0].id), code, ...v };
  }, (r) => r);
}

// Saving the route from the owner screen confirms the price is real: the "giá mẫu" flag goes away.
export async function updateRoute(db: Db, actor: Actor, id: number, input: RouteInput) {
  db = asActor(db, actor);
  const a = staff(actor, ["admin"]);
  const v = validate(input);
  return run(db, a, "c.route.updated", null, async (tx) => {
    const r = (await tx.query<Record<string, unknown>>("select * from routes where id = $1 for update", [Number(id)])).rows[0];
    if (!r) throw NOT_FOUND();
    const next: Record<string, unknown> = { name: v.name, rate_per_kg_vnd: v.ratePerKgVnd, divisor: v.divisor, rate_is_sample: false, dest_provinces: v.destProvinces };
    const changes = Object.entries(next)
      .filter(([k, val]) => (typeof val === "number" ? n(r[k]) !== val : Array.isArray(val) ? JSON.stringify(r[k] ?? []) !== JSON.stringify(val) : r[k] !== val))
      .map(([k, val]) => ({ field: k, from: typeof val === "number" ? n(r[k]) : r[k], to: val }));
    if (!changes.length) throw new ServiceError("Không có gì thay đổi.");
    await tx.query("update routes set name = $2, rate_per_kg_vnd = $3, divisor = $4, rate_is_sample = false, dest_provinces = $5 where id = $1", [Number(id), v.name, v.ratePerKgVnd, v.divisor, v.destProvinces]);
    return { id: Number(id), code: String(r.code), changes };
  }, (res) => res);
}

export async function setRouteActive(db: Db, actor: Actor, id: number, active: boolean) {
  db = asActor(db, actor);
  const a = staff(actor, ["admin"]);
  return run(db, a, active ? "c.route.enabled" : "c.route.disabled", null, async (tx) => {
    const r = (await tx.query<{ code: string; active: boolean }>("select code, active from routes where id = $1 for update", [Number(id)])).rows[0];
    if (!r) throw NOT_FOUND();
    if (r.active === active) throw new ServiceError(active ? "Tuyến đang bật." : "Tuyến đã tắt.");
    await tx.query("update routes set active = $2 where id = $1", [Number(id), active]);
    return { id: Number(id), code: r.code };
  }, (res) => res);
}
