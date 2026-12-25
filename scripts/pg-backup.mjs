// Unit 11: nightly database backup of the VPS Postgres (deploy/backup.sh calls this when DATABASE_URL is set).
//   node scripts/pg-backup.mjs
// pg_dump -Fc as the table owner (DATABASE_URL_OWNER, else DATABASE_URL), locked with BACKUP_PUBLIC_KEY (required
// when NODE_ENV=production), written to BACKUP_DIR as pg-YYYYMMDD-HHMMSS.dump.enc (0600), newest BACKUP_KEEP kept.
import { resolve } from "node:path";
import { backupKeyFromEnv, backupPgDump } from "../src/server/backup.ts";

try {
  const url = process.env.DATABASE_URL_OWNER || process.env.DATABASE_URL;
  if (!url) throw new Error("Chưa đặt DATABASE_URL.");
  const dir = resolve(process.env.BACKUP_DIR ?? ".data/backups");
  const keep = Math.max(1, Number(process.env.BACKUP_KEEP) || 14);
  const file = await backupPgDump(url, dir, { keep, publicKey: backupKeyFromEnv() });
  console.log(`Cơ sở dữ liệu: ${file.split(/[\\/]/).pop()}`);
} catch (err) {
  console.error(`Lỗi: ${err instanceof Error ? err.message : err}`);
  process.exit(1);
}
