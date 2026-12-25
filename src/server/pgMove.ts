import type { Db, Queryable } from "./db";

// Unit 11: move the data of an existing install (PGlite folder, or Supabase staging) into the VPS Postgres.
// App-level copy instead of pg_dump: PGlite cannot be dumped by the server's pg_dump, and Supabase runs a newer
// Postgres than Ubuntu's pg_dump 16 accepts. Both sides must be at the same migration level; the target must be
// the app's own fresh schema (no orders, no accounts). Run with the app stopped. Rows are copied as JSON and
// rebuilt by Postgres itself (json_populate_recordset), so every column type round-trips without client parsing.

const IDENT = /^[a-z_][a-z0-9_]*$/;
const q = (name: string) => {
  if (!IDENT.test(name)) throw new Error(`unexpected table name: ${name}`);
  return `"${name}"`;
};

export async function tableNames(db: Queryable): Promise<string[]> {
  const { rows } = await db.query<{ t: string }>("select tablename as t from pg_tables where schemaname = current_schema() order by 1");
  return rows.map((r) => r.t);
}

// Parents before children (foreign keys); a table pointing at itself is filled in one statement, which is fine.
export async function tablesInFkOrder(db: Queryable): Promise<string[]> {
  const tables = await tableNames(db);
  const { rows } = await db.query<{ child: string; parent: string }>(
    `select cl.relname as child, pl.relname as parent from pg_constraint c
     join pg_class cl on cl.oid = c.conrelid join pg_class pl on pl.oid = c.confrelid
     join pg_namespace n on n.oid = cl.relnamespace
     where c.contype = 'f' and n.nspname = current_schema() and c.conrelid <> c.confrelid`,
  );
  const deps = new Map(tables.map((t) => [t, new Set<string>()]));
  for (const r of rows) deps.get(r.child)?.add(r.parent);
  const out: string[] = [];
  const done = new Set<string>();
  while (out.length < tables.length) {
    const ready = tables.filter((t) => !done.has(t) && [...deps.get(t)!].every((p) => done.has(p) || !deps.has(p)));
    if (!ready.length) throw new Error(`foreign key cycle between: ${tables.filter((t) => !done.has(t)).join(", ")}`);
    for (const t of ready) { done.add(t); out.push(t); }
  }
  return out;
}

async function migrationIds(db: Queryable): Promise<string[]> {
  const t = await db.query<{ ok: string | null }>("select to_regclass('schema_migrations')::text as ok");
  if (!t.rows[0]?.ok) return [];
  return (await db.query<{ id: string }>("select id from schema_migrations order by id")).rows.map((r) => r.id);
}

export async function rowCounts(db: Queryable, tables: string[]): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of tables) out[t] = Number((await db.query<{ n: number }>(`select count(*)::int as n from ${q(t)}`)).rows[0].n);
  return out;
}

// The restore drill numbers (deploy/restore.sh prints the same from psql): order count, and for the 10 newest
// orders the number of custody moves of their parcels.
export async function drillSummary(db: Queryable): Promise<{ orders: number; last: { code: string; moves: number }[] }> {
  const orders = Number((await db.query<{ n: number }>("select count(*)::int as n from c_orders")).rows[0].n);
  const { rows } = await db.query<{ code: string; moves: number }>(
    `select o.code, (select count(*)::int from c_custody_moves m join c_parcels p on m.subject = 'parcel:' || p.code where p.order_code = o.code) as moves
     from c_orders o order by o.created_at desc, o.code desc limit 10`,
  );
  return { orders, last: rows.map((r) => ({ code: r.code, moves: Number(r.moves) })) };
}

export type MoveReport = { tables: { table: string; source: number; target: number }[]; ok: boolean };

export async function copyDatabase(src: Queryable, dst: Db): Promise<MoveReport> {
  const [a, b] = [await migrationIds(src), await migrationIds(dst)];
  if (!a.length) throw new Error("Nguồn chưa có bảng (schema_migrations).");
  if (!b.length) throw new Error("Đích chưa có bảng: khởi động ứng dụng một lần với DATABASE_URL mới (nó tự tạo bảng), dừng nó, rồi chạy lại.");
  if (a.join() !== b.join()) throw new Error(`Nguồn và đích khác phiên bản (nguồn ${a.length} migration, đích ${b.length}). Chạy cùng một bản ứng dụng trên cả hai trước.`);
  const real = await dst.query<{ n: number }>("select (select count(*) from c_orders) + (select count(*) from staff_users) as n");
  if (Number(real.rows[0].n) > 0) throw new Error("Đích đã có đơn hoặc tài khoản: không ghi đè dữ liệu thật. Dùng một cơ sở dữ liệu mới.");

  const srcTables = new Set(await tableNames(src));
  const order = (await tablesInFkOrder(dst)).filter((t) => t !== "schema_migrations");
  const missing = order.filter((t) => !srcTables.has(t));
  if (missing.length) throw new Error(`Nguồn thiếu bảng: ${missing.join(", ")}`);

  await dst.transaction(async (tx) => {
    // Rows the app seeded on its first start (settings, sample prices) are replaced by the source's.
    await tx.query(`truncate table ${order.map(q).join(", ")}`);
    for (const t of order) {
      // shortcut: one JSON document per table, fine for the trial's volume; page by primary key past ~100k rows.
      const { rows } = await src.query<{ j: string }>(`select coalesce(json_agg(t), '[]')::text as j from ${q(t)} t`);
      await tx.query(`insert into ${q(t)} select * from json_populate_recordset(null::${q(t)}, $1::json)`, [rows[0].j]);
    }
    // Serial ids continue after the copied rows.
    const seqs = await tx.query<{ seq: string; tbl: string; col: string }>(
      `select s.relname as seq, t.relname as tbl, a.attname as col from pg_class s
       join pg_depend d on d.objid = s.oid and d.deptype in ('a', 'i')
       join pg_class t on t.oid = d.refobjid join pg_attribute a on a.attrelid = t.oid and a.attnum = d.refobjsubid
       join pg_namespace n on n.oid = s.relnamespace
       where s.relkind = 'S' and n.nspname = current_schema()`,
    );
    for (const s of seqs.rows) {
      await tx.query(`select setval('${q(s.seq)}', coalesce((select max(${q(s.col)}) from ${q(s.tbl)}), 0) + 1, false)`);
    }
  });

  const [cs, cd] = [await rowCounts(src, order), await rowCounts(dst, order)];
  const tables = order.map((t) => ({ table: t, source: cs[t], target: cd[t] }));
  return { tables, ok: tables.every((r) => r.source === r.target) };
}
