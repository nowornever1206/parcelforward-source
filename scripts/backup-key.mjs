// Backups locked with the system owner's key. See deploy/SAO-LUU.md, "Khóa sao lưu".
//
//   node scripts/backup-key.mjs keygen <folder>
//       Run on the OWNER's computer (never on the server). Asks a passphrase (twice, hidden) and writes
//       <folder>/backup-private.pem (locked with that passphrase; keep it on the owner's computer/USB)
//       and <folder>/backup-public.txt (one line: paste it as BACKUP_PUBLIC_KEY in the server env file).
//   node scripts/backup-key.mjs encrypt <in> <out>
//       Locks a file with BACKUP_PUBLIC_KEY (deploy/backup.sh uses this for the photo archive).
//   node scripts/backup-key.mjs decrypt <in.enc> <out> <backup-private.pem>
//       Opens a locked backup. Asks the passphrase (or reads BACKUP_KEY_PASSPHRASE).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { decryptFile, encryptFile, newBackupKeyPair, readPublicKey } from "../src/server/backup.ts";

function fail(msg) {
  console.error(`Lỗi: ${msg}`);
  process.exit(1);
}

// Piped input (scripts, tests): read every line once, then hand them out in order.
let piped = null;
async function pipedLine() {
  if (!piped) {
    piped = [];
    for await (const l of createInterface({ input: process.stdin })) piped.push(l);
  }
  return piped.shift() ?? "";
}

function askHidden(q) {
  if (!process.stdin.isTTY) return pipedLine();
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = (s) => { if (s.includes(q)) process.stdout.write(q); };
    rl.question(q, (a) => { rl.close(); process.stdout.write("\n"); resolve(a); });
  });
}

const [cmd, a1, a2, a3] = process.argv.slice(2);
try {
  if (cmd === "keygen") {
    if (!a1) fail("Cách dùng: node scripts/backup-key.mjs keygen <thư-mục>");
    const priv = join(a1, "backup-private.pem"), pub = join(a1, "backup-public.txt");
    if (existsSync(priv)) fail(`${priv} đã có. Không ghi đè khóa cũ (bản sao lưu cũ cần nó).`);
    const p1 = await askHidden("Mật khẩu khóa (ít nhất 12 ký tự, không hiện khi gõ): ");
    const p2 = await askHidden("Nhập lại: ");
    if (p1 !== p2) fail("Hai lần nhập không khớp.");
    const { publicKey, privateKey } = newBackupKeyPair(p1);
    mkdirSync(a1, { recursive: true });
    writeFileSync(priv, privateKey, { mode: 0o600 });
    writeFileSync(pub, Buffer.from(publicKey).toString("base64") + "\n");
    console.log(`Đã tạo:\n  ${priv}  (GIỮ KỸ: mất khóa này hoặc quên mật khẩu = không mở được bản sao lưu nào)\n  ${pub}  (dán vào BACKUP_PUBLIC_KEY= trên máy chủ)`);
  } else if (cmd === "encrypt") {
    if (!a1 || !a2) fail("Cách dùng: node scripts/backup-key.mjs encrypt <tệp> <tệp.enc>");
    const key = readPublicKey(process.env.BACKUP_PUBLIC_KEY);
    if (!key) fail("Chưa đặt BACKUP_PUBLIC_KEY.");
    await encryptFile(a1, a2, key);
  } else if (cmd === "decrypt") {
    if (!a1 || !a2 || !a3) fail("Cách dùng: node scripts/backup-key.mjs decrypt <tệp.enc> <tệp-ra> <backup-private.pem>");
    const pass = process.env.BACKUP_KEY_PASSPHRASE ?? (await askHidden("Mật khẩu khóa: "));
    await decryptFile(a1, a2, readFileSync(a3, "utf8"), pass);
    console.log(`Đã mở khóa: ${a2}`);
  } else {
    fail("Lệnh: keygen | encrypt | decrypt (xem đầu tệp scripts/backup-key.mjs).");
  }
} catch (err) {
  fail(err instanceof Error ? err.message : String(err));
}
