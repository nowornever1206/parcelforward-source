import { createHash } from "node:crypto";
import { ServiceError, audit, type Actor } from "../audit";
import { cached } from "../cache";
import type { Db, Queryable } from "../db";
import { staff } from "../c/core";
import { parseEllieWorkbook, PriceImportError, type ParsedPriceList } from "./ellie-import";

// Plan 10 P1: store an imported price list as a new version, activate it, read it back.
// Supplier prices are internal: only the system owner imports; owner and agency managers read.

const SUPPLIER = "ellie";
const CHUNK = 400;

async function insertMany(q: Queryable, table: string, cols: string[], rows: unknown[][]) {
  for (let i = 0; i < rows.length; i += CHUNK) {
    const part = rows.slice(i, i + CHUNK);
    const args: unknown[] = [];
    const values = part.map((r) => `(${r.map((v) => { args.push(v); return `$${args.length}`; }).join(",")})`).join(",");
    await q.query(`insert into ${table} (${cols.join(",")}) values ${values}`, args);
  }
}

export function summarize(p: ParsedPriceList) {
  const zones: Record<string, number> = {};
  for (const z of p.zones) zones[z.scheme] = (zones[z.scheme] ?? 0) + 1;
  return { sheets: p.sheets.length, tables: p.tables.length, cells: p.tables.reduce((t, x) => t + x.cells.length, 0), zones, surcharges: p.surcharges.length, notes: p.notes.length };
}

/** Parses the file and saves it as a draft version. Same file twice → the existing version is returned. */
export async function importEllie(db: Db, actor: Actor, file: Uint8Array, sourceName: string, effectiveLabel?: string) {
  const a = staff(actor, ["admin"]);
  const sha256 = createHash("sha256").update(file).digest("hex");
  const same = (await db.query<{ id: number; status: string }>("select id, status from price_lists where supplier = $1 and sha256 = $2 order by id desc limit 1", [SUPPLIER, sha256])).rows[0];
  if (same) return { id: Number(same.id), status: same.status, duplicate: true };
  let parsed: ParsedPriceList;
  try {
    parsed = await parseEllieWorkbook(file);
  } catch (e) {
    if (e instanceof PriceImportError) {
      await audit(db, a, "pricing.import", null, "failure", { reason: e.message, sourceName });
      throw new ServiceError(e.message);
    }
    throw e;
  }
  const summary = summarize(parsed);
  const id = await db.transaction(async (tx) => {
    const listId = Number((await tx.query<{ id: number }>(
      "insert into price_lists (supplier, source_name, sha256, effective_label, summary, imported_by) values ($1,$2,$3,$4,$5,$6) returning id",
      [SUPPLIER, sourceName.slice(0, 200), sha256, effectiveLabel ?? null, JSON.stringify(summary), a.id],
    )).rows[0].id);
    for (const t of parsed.tables) {
      const tableId = Number((await tx.query<{ id: number }>(
        "insert into price_tables (list_id, code, sheet, title, kind, currency, columns, rows, meta) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id",
        [listId, t.code, t.sheet, t.title, t.kind, t.currency, JSON.stringify(t.columns), JSON.stringify(t.rows), JSON.stringify(t.meta)],
      )).rows[0].id);
      await insertMany(tx, "price_cells", ["table_id", "row_key", "col_key", "amount", "raw", "src"], t.cells.map((c) => [tableId, c.row, c.col, c.amount, c.raw, c.src]));
    }
    await insertMany(tx, "price_zones", ["list_id", "scheme", "key", "zone", "extra", "src"], parsed.zones.map((z) => [listId, z.scheme, z.key, z.zone, JSON.stringify(z.extra), z.src]));
    await insertMany(tx, "price_surcharges", ["list_id", "grp", "label", "raw", "low", "high", "unit", "case_by_case", "not_accepted", "src"],
      parsed.surcharges.map((s) => [listId, s.group, s.label, s.raw, s.low, s.high, s.unit, s.caseByCase, s.notAccepted, s.src]));
    await insertMany(tx, "price_notes", ["list_id", "sheet", "src", "text"], parsed.notes.map((n) => [listId, n.sheet, n.src, n.text]));
    await audit(tx, a, "pricing.import", null, "success", { listId, sourceName, sha256, ...summary });
    return listId;
  });
  return { id, status: "draft", duplicate: false, summary };
}

/** Makes one version the active one; the previous active version is retired (kept for old quotes). */
export async function activatePriceList(db: Db, actor: Actor, id: number) {
  const a = staff(actor, ["admin"]);
  return db.transaction(async (tx) => {
    const l = (await tx.query<{ id: number; status: string }>("select id, status from price_lists where id = $1 and supplier = $2 for update", [Number(id), SUPPLIER])).rows[0];
    if (!l) throw new ServiceError("Không tìm thấy bảng giá.", "not_found");
    if (l.status === "active") return { id: Number(l.id) };
    await tx.query("update price_lists set status = 'retired' where supplier = $1 and status = 'active'", [SUPPLIER]);
    await tx.query("update price_lists set status = 'active', activated_at = now() where id = $1", [l.id]);
    await audit(tx, a, "pricing.activated", null, "success", { listId: Number(l.id) });
    return { id: Number(l.id) };
  });
}

const READERS = ["admin", "manager"] as ("admin" | "manager")[];

export async function listPriceLists(q: Queryable, actor: Actor) {
  staff(actor, READERS);
  return (await q.query<Record<string, unknown>>("select id, source_name, effective_label, status, summary, imported_at, activated_at from price_lists where supplier = $1 order by id desc", [SUPPLIER])).rows;
}

async function loadActiveListId(q: Queryable): Promise<number | null> {
  const r = (await q.query<{ id: number }>("select id from price_lists where supplier = $1 and status = 'active'", [SUPPLIER])).rows[0];
  return r ? Number(r.id) : null;
}

async function loadTable(q: Queryable, listId: number, code: string) {
  const t = (await q.query<Record<string, unknown>>("select * from price_tables where list_id = $1 and code = $2", [listId, code])).rows[0];
  if (!t) return null;
  const cells = (await q.query<{ row_key: string; col_key: string; amount: string | number | null; raw: string; src: string }>(
    "select row_key, col_key, amount, raw, src from price_cells where table_id = $1", [t.id],
  )).rows;
  const grid: Record<string, Record<string, { amount: number | null; raw: string; src: string }>> = {};
  for (const c of cells) (grid[c.row_key] ??= {})[c.col_key] = { amount: c.amount === null ? null : Number(c.amount), raw: c.raw, src: c.src };
  return {
    code: String(t.code), sheet: String(t.sheet), title: String(t.title), kind: String(t.kind), currency: String(t.currency),
    columns: t.columns as { key: string; label: string }[], rows: t.rows as { key: string; label: string; fromKg: number | null; toKg: number | null; kind: string }[],
    meta: t.meta as Record<string, unknown>, grid,
  };
}

// Unit 04: price lists are shared and read on every quote card; served from the in-process cache (src/server/cache.ts).
export async function activeListId(q: Queryable): Promise<number | null> {
  return cached(q, "price:active", loadActiveListId);
}

/** One table with its cells as a grid (rows × columns), for the price viewer and the calculator. */
export async function priceTable(q: Queryable, actor: Actor, listId: number, code: string) {
  staff(actor, READERS);
  return cached(q, `price:${Number(listId)}:${code}`, (c) => loadTable(c, Number(listId), code));
}

/** The active list's id and one of its tables, in one cache read (the quote card). */
export async function activePriceTable(q: Queryable, actor: Actor, code: string) {
  staff(actor, READERS);
  return cached(q, `price:active:${code}`, async (c) => {
    const listId = await loadActiveListId(c);
    return { listId, table: listId ? await loadTable(c, listId, code) : null };
  });
}

export async function priceTables(q: Queryable, actor: Actor, listId: number) {
  staff(actor, READERS);
  return (await q.query<{ code: string; title: string; sheet: string; kind: string }>("select code, title, sheet, kind from price_tables where list_id = $1 order by id", [listId])).rows;
}

const PAD: Record<string, number> = { au_air: 4, au_sea: 4, nz: 4, us_das: 5 };

/** Postcode → zone in the active version. US 3-digit zones match on the ZIP prefix range. */
export async function lookupZone(q: Queryable, actor: Actor, listId: number, scheme: string, postcode: string) {
  staff(actor, READERS);
  const pc = postcode.trim();
  if (scheme === "us_zip3") {
    const p3 = pc.replace(/\D/g, "").padStart(5, "0").slice(0, 3);
    const rows = (await q.query<{ zone: string; extra: { from: string; to: string; area: string } }>("select zone, extra from price_zones where list_id = $1 and scheme = 'us_zip3'", [listId])).rows;
    const hit = rows.find((r) => r.extra.from <= p3 && p3 <= r.extra.to);
    return hit ? { zone: hit.zone, extra: hit.extra } : null;
  }
  const key = PAD[scheme] ? pc.replace(/\D/g, "").padStart(PAD[scheme], "0") : pc.toUpperCase();
  // The sheet lists a few keys twice with different zones (14 US ZIPs: DAS and Remote; one AU suburb). Answer
  // the first row of the sheet (src is "SHEET!A10": shorter, then lower, is earlier), and say that the sheet disagrees with itself (audit
  // 21/11/2026: "limit 1" with no order returned either one).
  const rows = (await q.query<{ zone: string; extra: Record<string, unknown> }>("select zone, extra from price_zones where list_id = $1 and scheme = $2 and key = $3 order by length(src), src", [listId, scheme, key])).rows;
  if (!rows.length) return null;
  const others = [...new Set(rows.map((r) => r.zone))].filter((z) => z !== rows[0].zone);
  return { ...rows[0], conflict: others.length ? others : null };
}

export async function priceSurcharges(q: Queryable, actor: Actor, listId: number) {
  staff(actor, READERS);
  return (await q.query<Record<string, unknown>>("select grp, label, raw, low, high, unit, case_by_case, not_accepted, src from price_surcharges where list_id = $1 order by id", [listId])).rows;
}
