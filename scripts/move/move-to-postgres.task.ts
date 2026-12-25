// @vitest-environment node
// Unit 11: copy an existing install's data into the VPS Postgres, then compare row counts table by table.
//   MOVE_FROM=<PGlite folder | postgres://… (Supabase, as the table owner)> DATABASE_URL_OWNER=postgres://pf_owner:…@127.0.0.1/parcelforward \
//   npx vitest run --config scripts/move/vitest.move.mts
// Normally called by deploy/move-to-postgres.sh (app stopped). A PGlite folder is copied first and the COPY is
// migrated to the current version: the original folder is never written.
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";
import { test } from "vitest";
import { fromPglite, fromPool, migrate, type Db } from "@/server/db";
import { copyDatabase, drillSummary } from "@/server/pgMove";

test("move data into Postgres", async () => {
  const from = process.env.MOVE_FROM, to = process.env.DATABASE_URL_OWNER;
  if (!from || !to) throw new Error("Cần MOVE_FROM (thư mục PGlite hoặc postgres://…) và DATABASE_URL_OWNER.");
  let src: Db, work: string | null = null;
  if (/^postgres(ql)?:\/\//.test(from)) src = fromPool(new pg.Pool({ connectionString: from, max: 2 }));
  else {
    work = mkdtempSync(join(tmpdir(), "pf-move-"));
    cpSync(from, join(work, "pg"), { recursive: true, filter: (f) => !f.endsWith("postmaster.pid") });
    src = fromPglite(await PGlite.create(join(work, "pg")));
    await migrate(src);
  }
  const dst = fromPool(new pg.Pool({ connectionString: to, max: 2 }));
  try {
    const r = await copyDatabase(src, dst);
    for (const t of r.tables) console.log(`${t.source === t.target ? "OK  " : "KHÁC"} ${t.table.padEnd(28)} nguồn ${t.source}  đích ${t.target}`);
    const [a, b] = [await drillSummary(src), await drillSummary(dst)];
    console.log(`Số đơn: nguồn ${a.orders}, đích ${b.orders}`);
    for (const [i, o] of b.last.entries()) console.log(`  ${o.code}: ${o.moves} lần giao nhận (nguồn ${a.last[i]?.moves ?? "?"})`);
    if (!r.ok || JSON.stringify(a) !== JSON.stringify(b)) throw new Error("Số dòng KHÔNG khớp: đừng chạy ứng dụng trên dữ liệu này, xem các dòng KHÁC ở trên.");
    console.log("Đã chuyển xong, số dòng khớp từng bảng.");
  } finally {
    await dst.close();
    await src.close();
    if (work) rmSync(work, { recursive: true, force: true });
  }
});
