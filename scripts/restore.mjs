// D3: load a backup tarball into a NEW, empty data folder.  Usage: node scripts/restore.mjs <file.tar.gz[.enc]> <new-folder>
// Normally called by deploy/restore.sh, which stops the service and swaps the folders.
// A locked backup (.enc) needs BACKUP_PRIVATE_KEY_FILE (the owner's backup-private.pem) and the passphrase
// (asked here, or BACKUP_KEY_PASSPHRASE).
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { isEncryptedBackup, restoreBackup } from "../src/server/backup.ts";

const [file, target] = process.argv.slice(2);
if (!file || !target) {
  console.error("Cách dùng: node scripts/restore.mjs <tệp-sao-lưu.tar.gz[.enc]> <thư-mục-mới>");
  process.exit(2);
}

function askHidden(q) {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: !!process.stdin.isTTY });
    rl._writeToOutput = (s) => { if (s.includes(q)) process.stdout.write(q); };
    rl.question(q, (a) => { rl.close(); process.stdout.write("\n"); resolve(a); });
  });
}

try {
  let key;
  if (isEncryptedBackup(file)) {
    const keyFile = process.env.BACKUP_PRIVATE_KEY_FILE;
    if (!keyFile) throw new Error("Bản sao lưu đã mã hóa: đặt BACKUP_PRIVATE_KEY_FILE=<đường dẫn backup-private.pem>.");
    key = { privateKey: readFileSync(keyFile, "utf8"), passphrase: process.env.BACKUP_KEY_PASSPHRASE ?? (await askHidden("Mật khẩu khóa sao lưu: ")) };
  }
  await restoreBackup(file, target, key);
  console.log(`Đã khôi phục ${file} vào ${target}.`);
} catch (err) {
  console.error(`Lỗi: ${err instanceof Error ? err.message : err}`);
  process.exit(1);
}
