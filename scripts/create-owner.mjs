// D4: create the first system-owner account.  Usage:  npm run create-owner [-- --force-additional]
// Unit 10a: npm run create-owner -- --reset   sets a new password for an existing owner, clears their two-step sign-in and
// ends their sessions (the only way to reset an owner: the web screens refuse it). Asks email and the password twice.
// Run on the server with the app STOPPED (PGlite allows one process per data folder):
//   sudo systemctl stop <service>; npm run create-owner; sudo systemctl start <service>
// The app must have started once before (so the tables exist).
// Prompts for email, name and the password twice with hidden input. The password is never printed or logged.
// If stdin is not a terminal (automated tests), the four answers are read as lines from stdin.
import { createInterface } from "node:readline";
import { existsSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";
import { hashPassword } from "../src/server/crypto.ts";
import { createOwner, dataDirLocked, OwnerError, resetOwner } from "../src/server/owner.ts";

const dataDir = process.env.DATA_DIR ?? ".data/pg";
// Unit 11: on the VPS Postgres, as the table owner (pf_app cannot write the audit row without a context). The app may
// keep running: Postgres serves many processes.
const pgUrl = process.env.DATABASE_URL_OWNER || process.env.DATABASE_URL;
const force = process.argv.includes("--force-additional");
const reset = process.argv.includes("--reset");

function fail(msg) {
  console.error(`Lỗi: ${msg}`);
  process.exit(1);
}

async function askAll() {
  if (!process.stdin.isTTY) {
    const lines = [];
    const rl = createInterface({ input: process.stdin });
    for await (const l of rl) lines.push(l);
    return lines;
  }
  const out = [];
  const ask = (q, hidden) =>
    new Promise((resolve) => {
      const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
      if (hidden) {
        // Print the prompt once, then swallow every echoed character.
        rl._writeToOutput = (s) => { if (s.includes(q)) process.stdout.write(q); };
      }
      rl.question(q, (a) => { rl.close(); if (hidden) process.stdout.write("\n"); resolve(a); });
    });
  out.push(await ask("Email chủ hệ thống: ", false));
  if (!reset) out.push(await ask("Tên hiển thị: ", false));
  out.push(await ask("Mật khẩu (ít nhất 10 ký tự, không hiện khi gõ): ", true));
  out.push(await ask("Nhập lại mật khẩu: ", true));
  return out;
}

if (!pgUrl && !existsSync(dataDir)) fail(`Không thấy thư mục dữ liệu ${dataDir}. Chạy ứng dụng một lần trước (để tạo bảng), dừng nó, rồi chạy lại lệnh này.`);
if (!pgUrl && dataDirLocked(dataDir)) {
  fail(
    `Ứng dụng đang chạy (có ${dataDir}/postmaster.pid). Hãy dừng dịch vụ trước rồi chạy lại.\n` +
      "Nếu chắc chắn ứng dụng đã dừng (ví dụ máy vừa mất điện), xóa file postmaster.pid đó rồi chạy lại.",
  );
}

const answers = await askAll();
const [email, name, password, confirm] = reset ? [answers[0], "", answers[1], answers[2]] : answers;
let db;
if (pgUrl) {
  db = new pg.Client({ connectionString: pgUrl });
  try {
    await db.connect();
  } catch {
    fail("Không kết nối được cơ sở dữ liệu (DATABASE_URL_OWNER). Kiểm tra PostgreSQL đang chạy: systemctl status postgresql");
  }
  db.close = () => db.end();
} else db = await PGlite.create(dataDir);
try {
  const has = (await db.query("select to_regclass('public.staff_users') as t")).rows[0].t;
  if (!has) throw new OwnerError("Cơ sở dữ liệu chưa có bảng. Chạy ứng dụng một lần trước, dừng nó, rồi chạy lại lệnh này.");
  if (reset) {
    const r = await resetOwner(db, { email, password, confirm }, hashPassword);
    console.log(`Đã đặt lại mật khẩu và gỡ xác thực 2 bước của ${r.email}. Khởi động lại ứng dụng, đăng nhập rồi bật lại xác thực 2 bước.`);
  } else {
    const r = await createOwner(db, { email, name, password, confirm, forceAdditional: force }, hashPassword);
    console.log(`Đã tạo tài khoản chủ hệ thống: ${r.email}. Khởi động lại ứng dụng rồi đăng nhập.`);
  }
  await db.close();
  process.exit(0); // PGlite can keep the event loop alive after close
} catch (err) {
  await db.close(); // always release the folder (removes postmaster.pid)
  fail(err instanceof OwnerError ? err.message : "Không tạo được tài khoản (lỗi hệ thống).");
}
