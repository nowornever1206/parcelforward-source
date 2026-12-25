// Photo/video backup as a mirror (see src/server/backup.ts and deploy/SAO-LUU.md).
//
//   node scripts/media-backup.mjs backup <MEDIA_DIR> <mirror-folder>
//       Nightly (deploy/backup.sh). Copies only photos not mirrored yet, locked with BACKUP_PUBLIC_KEY when
//       set (required when NODE_ENV=production). Photos removed from MEDIA_DIR stay BACKUP_KEEP days (default 14) in the mirror, then go.
//   node scripts/media-backup.mjs restore <mirror-folder> <EMPTY-media-folder> [backup-private.pem]
//       Puts the photos back (deploy/restore.sh). Locked mirrors need the private key; the passphrase is
//       asked once (or read from BACKUP_KEY_PASSPHRASE). Photos that had left MEDIA_DIR before the last backup
//       are skipped; RESTORE_INCLUDE_GONE=1 brings them back too.
//   The backup stops (exit 1, mirror untouched) when MEDIA_DIR is empty or half the mirrored photos vanished at
//   once (disk not mounted?). BACKUP_MEDIA_FORCE=1 accepts the loss.
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { backupKeyFromEnv, mirrorMedia, restoreMedia } from "../src/server/backup.ts";

function fail(msg) {
  console.error(`Lỗi: ${msg}`);
  process.exit(1);
}

function askHidden(q) {
  if (!process.stdin.isTTY) return new Promise((res) => createInterface({ input: process.stdin }).once("line", res));
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = (s) => { if (s.includes(q)) process.stdout.write(q); };
    rl.question(q, (a) => { rl.close(); process.stdout.write("\n"); resolve(a); });
  });
}

const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;
const [cmd, a1, a2, a3] = process.argv.slice(2);
try {
  if (cmd === "backup") {
    if (!a1 || !a2) fail("Cách dùng: node scripts/media-backup.mjs backup <MEDIA_DIR> <thư-mục-sao-lưu-ảnh>");
    const keepDays = Number(process.env.BACKUP_KEEP ?? 14);
    if (!Number.isFinite(keepDays) || keepDays < 1) fail("BACKUP_KEEP phải là số ngày >= 1.");
    const force = process.env.BACKUP_MEDIA_FORCE === "1";
    const r = await mirrorMedia(a1, a2, { publicKey: backupKeyFromEnv(), keepDays, force });
    console.log(`Ảnh: thêm ${r.added} tệp (${mb(r.addedBytes)}), xóa hẳn ${r.removed}, đang giữ thêm ${r.waiting} tệp đã rời kho; bản sao lưu ảnh ${r.files} tệp, ${mb(r.bytes)}.`);
  } else if (cmd === "restore") {
    if (!a1 || !a2) fail("Cách dùng: node scripts/media-backup.mjs restore <thư-mục-sao-lưu-ảnh> <thư-mục-ảnh-trống> [backup-private.pem]");
    const key = a3 ? { privateKey: readFileSync(a3, "utf8"), passphrase: process.env.BACKUP_KEY_PASSPHRASE ?? (await askHidden("Mật khẩu khóa: ")) } : undefined;
    const r = await restoreMedia(a1, a2, key, { includeGone: process.env.RESTORE_INCLUDE_GONE === "1" });
    console.log(`Đã khôi phục ${r.files} tệp ảnh/video vào ${a2}.`);
    process.exit(0);
  } else {
    fail("Lệnh: backup | restore (xem đầu tệp scripts/media-backup.mjs).");
  }
} catch (err) {
  fail(err instanceof Error ? err.message : String(err));
}
