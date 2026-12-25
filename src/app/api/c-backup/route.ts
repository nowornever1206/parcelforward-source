import { createHash, timingSafeEqual } from "node:crypto";
import { resolve } from "node:path";
import { NextResponse, type NextRequest } from "next/server";
import { audit } from "@/server/audit";
import { backupDatabase, backupKeyFromEnv } from "@/server/backup";
import { logError } from "@/server/log";
import { getDb } from "@/server/db";

// D3: nightly database backup, taken inside the app process (see src/server/backup.ts for why).
//   curl -fsS -X POST -H "Authorization: Bearer $BACKUP_SECRET" http://127.0.0.1:3000/api/c-backup
// Only the Bearer secret BACKUP_SECRET (at least 16 characters) is accepted; without it the route is off.
// Files go to BACKUP_DIR (default .data/backups); the newest BACKUP_KEEP (default 14) are kept.
function bearerOk(request: NextRequest): boolean {
  const secret = process.env.BACKUP_SECRET;
  const header = request.headers.get("authorization") ?? "";
  if (!secret || secret.length < 16 || !header.startsWith("Bearer ")) return false;
  const h = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(h(header.slice(7)), h(secret));
}

export async function POST(request: NextRequest) {
  if (!bearerOk(request)) return NextResponse.json({ error: "Bạn không có quyền làm thao tác này." }, { status: 403 });
  const db = await getDb();
  if (!db.pglite) return NextResponse.json({ error: "Cơ sở dữ liệu Postgres được nhà cung cấp tự sao lưu; lệnh này chỉ dành cho bản chạy trên VPS." }, { status: 400 });
  const pglite = db.pglite;
  let publicKey: string | null;
  try {
    publicKey = backupKeyFromEnv();
  } catch (err) {
    // Missing or broken key: say why (the message names only the env variable) and write nothing.
    await audit(db, { type: "system" }, "c.backup.created", null, "failure", { reason: "key" }).catch(() => undefined);
    return NextResponse.json({ error: err instanceof Error ? err.message : "Khóa sao lưu không hợp lệ." }, { status: 500 });
  }
  try {
    const dir = resolve(/*turbopackIgnore: true*/ process.env.BACKUP_DIR ?? ".data/backups");
    const keep = Math.max(1, Number(process.env.BACKUP_KEEP) || 14);
    const file = await backupDatabase(pglite, dir, { keep, publicKey });
    await audit(db, { type: "system" }, "c.backup.created", null, "success", { file: file.split(/[\/]/).pop(), encrypted: !!publicKey });
    return NextResponse.json({ ok: true, file: file.split(/[\/]/).pop(), encrypted: !!publicKey });
  } catch (err) {
    logError("c-backup", err);
    await audit(db, { type: "system" }, "c.backup.created", null, "failure", {}).catch(() => undefined);
    return NextResponse.json({ error: "Không sao lưu được." }, { status: 500 });
  }
}
