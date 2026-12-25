import { chmodSync, closeSync, copyFileSync, createReadStream, createWriteStream, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync, type Stats } from "node:fs";
import { constants, createCipheriv, createDecipheriv, createPublicKey, generateKeyPairSync, privateDecrypt, publicEncrypt, randomBytes, createPrivateKey, type KeyObject } from "node:crypto";
import { spawn } from "node:child_process";
import { Transform, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { dirname, join, relative, sep } from "node:path";
import { PGlite } from "@electric-sql/pglite";

// D3: backup of the database folder.
// PGlite is single-process: no second process may open the live folder, and copying the files while
// the server writes them can give a torn copy. So the dump runs INSIDE the app process
// (PGlite.dumpDataDir), which goes through the same single connection as every other query: it is a
// consistent snapshot with no downtime. A cron/systemd timer triggers it via POST /api/c-backup with
// the Bearer secret BACKUP_SECRET (deploy/backup.sh). Restore loads the tarball into an EMPTY folder.
// Only node: and pglite imports so scripts/restore.mjs can load this file with plain Node.

// ".enc": locked with the owner's public key (see backupCrypto.ts); the server cannot open it.
// Unit 11: "pg-….dump" = pg_dump custom-format archive of the VPS Postgres; "pg-….tar.gz" = PGlite folder (dev).
export const BACKUP_PATTERN = /^pg-\d{8}-\d{6}\.(tar\.gz|dump)(\.enc)?$/;

type Dumpable = { dumpDataDir(compression?: "gzip" | "none" | "auto"): Promise<File | Blob> };

const pad = (n: number) => String(n).padStart(2, "0");
export function backupName(now: Date, ext = "tar.gz"): string {
  const d = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}`;
  const t = `${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`;
  return `pg-${d}-${t}.${ext}`;
}

// Delete all but the newest `keep` backups (names sort by time). Other files are left alone.
export function pruneBackups(dir: string, keep: number): string[] {
  const all = readdirSync(dir).filter((f) => BACKUP_PATTERN.test(f)).sort();
  const gone = all.slice(0, Math.max(0, all.length - Math.max(1, keep)));
  for (const f of gone) rmSync(join(dir, f), { force: true });
  return gone;
}

// With publicKey the plain dump never touches the disk: only the locked file is written.
// Unit 03: folders 0700 and files 0600, so only the app user can read a backup on the server.
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

// The owner's public key from the env. On the production server a backup without it is refused: an open copy
// of every customer's data must never sit on the disk or leave the server.
export function backupKeyFromEnv(env: Record<string, string | undefined> = process.env): string | null {
  const key = readPublicKey(env.BACKUP_PUBLIC_KEY);
  if (!key && env.NODE_ENV === "production") throw new Error("Chưa đặt BACKUP_PUBLIC_KEY: bản chạy thật không sao lưu khi chưa mã hóa.");
  return key;
}

export async function backupDatabase(db: Dumpable, dir: string, opts: { keep?: number; now?: Date; publicKey?: string | null } = {}): Promise<string> {
  mkdirSync(dir, { recursive: true, mode: DIR_MODE });
  const blob = await db.dumpDataDir("gzip");
  const plain = Buffer.from(await blob.arrayBuffer());
  const file = join(dir, backupName(opts.now ?? new Date()) + (opts.publicKey ? ENC_SUFFIX : ""));
  const tmp = `${file}.part`;
  // Leftovers of runs that died half-way (disk full) are removed first: they only make a full disk worse.
  for (const f of readdirSync(dir)) if (f.startsWith("pg-") && f.endsWith(".part")) rmSync(join(dir, f), { force: true });
  try {
    writeFileSync(tmp, opts.publicKey ? encryptBuffer(plain, opts.publicKey) : plain, { mode: FILE_MODE });
    renameSync(tmp, file); // a half-written file never looks like a finished backup
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
  pruneBackups(dir, opts.keep ?? 14);
  return file;
}

/* ------------------------------------------------ unit 11: pg_dump of the VPS Postgres */

// libpq settings from a postgres:// URL, so the password goes to pg_dump through its environment and never
// appears on a command line (visible to every user in `ps`).
export function pgEnvFromUrl(url: string): Record<string, string> {
  const u = new URL(url);
  if (!/^postgres(ql)?:$/.test(u.protocol)) throw new Error("DATABASE_URL không phải postgres://");
  const env: Record<string, string> = { PGHOST: u.hostname || "127.0.0.1", PGPORT: u.port || "5432", PGDATABASE: decodeURIComponent(u.pathname.replace(/^\//, "")) };
  if (u.username) env.PGUSER = decodeURIComponent(u.username);
  if (u.password) env.PGPASSWORD = decodeURIComponent(u.password);
  const ssl = u.searchParams.get("sslmode");
  if (ssl) env.PGSSLMODE = ssl;
  return env;
}

// pg_dump -Fc of the whole database, as the table owner (DATABASE_URL_OWNER: pf_app cannot read past RLS).
// Streamed straight into the locked file: the plain dump never touches the disk when publicKey is set.
// command: for tests (a fake pg_dump); the real one is found on PATH.
export async function backupPgDump(url: string, dir: string, opts: { keep?: number; now?: Date; publicKey?: string | null; command?: string[] } = {}): Promise<string> {
  mkdirSync(dir, { recursive: true, mode: DIR_MODE });
  for (const f of readdirSync(dir)) if (f.startsWith("pg-") && f.endsWith(".part")) rmSync(join(dir, f), { force: true });
  const file = join(dir, backupName(opts.now ?? new Date(), "dump") + (opts.publicKey ? ENC_SUFFIX : ""));
  const tmp = `${file}.part`;
  const [cmd, ...args] = opts.command ?? ["pg_dump", "-Fc", "--no-password"];
  const child = spawn(cmd, args, { env: { ...process.env, ...pgEnvFromUrl(url) }, stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (b: Buffer) => { stderr = (stderr + b.toString()).slice(-2000); });
  const exited = new Promise<number>((res, rej) => { child.on("error", rej); child.on("close", (code) => res(code ?? 1)); });
  exited.catch(() => undefined); // awaited below; a missing pg_dump rejects before that
  // The plain dump is checked before it is encrypted (review 2026-12-05): an .enc file always has a header, so
  // its size alone cannot show an empty or foreign output. A custom-format dump starts with "PGDMP".
  let head = Buffer.alloc(0);
  const tap = new Transform({ transform(chunk: Buffer, _e, cb) { if (head.length < 5) head = Buffer.concat([head, chunk]).subarray(0, 5); cb(null, chunk); } });
  const out = child.stdout.pipe(tap);
  try {
    if (opts.publicKey) await encryptStream(out, tmp, opts.publicKey);
    else await pipeline(out, createWriteStream(tmp, { mode: FILE_MODE }));
    const code = await exited;
    // stderr of pg_dump names objects and the server, never row data or the password.
    if (code !== 0) throw new Error(`pg_dump lỗi (mã ${code}): ${stderr.trim()}`);
    if (head.toString("latin1") !== "PGDMP") throw new Error("pg_dump không ghi ra bản sao lưu hợp lệ.");
    renameSync(tmp, file);
  } catch (err) {
    child.kill();
    rmSync(tmp, { force: true });
    throw err;
  }
  pruneBackups(dir, opts.keep ?? 14);
  return file;
}

// Load a backup into a new folder. Refuses a non-empty target so a live folder is never overwritten.
// A locked (.enc) backup needs the owner's private key and its passphrase.
export async function restoreBackup(file: string, targetDir: string, key?: { privateKey: string; passphrase: string }): Promise<void> {
  if (existsSync(targetDir) && readdirSync(targetDir).length > 0) {
    throw new Error(`Thư mục đích không trống (not empty): ${targetDir}`);
  }
  const encrypted = isEncryptedBackup(file);
  if (encrypted && !key) throw new Error("Bản sao lưu đã mã hóa: cần khóa riêng của chủ hệ thống (BACKUP_PRIVATE_KEY_FILE) và mật khẩu khóa.");
  const data = encrypted ? decryptBuffer(readFileSync(file), key!.privateKey, key!.passphrase) : readFileSync(file);
  mkdirSync(targetDir, { recursive: true });
  const db = await PGlite.create(targetDir, { loadDataDir: new Blob([new Uint8Array(data)]) });
  try {
    await db.query("select 1");
  } finally {
    await db.close();
  }
}

/* ------------------------------------------------ locked backups */

// Backups locked with the system owner's key (security review 20/11/2026).
// The server only holds the PUBLIC key (BACKUP_PUBLIC_KEY): it can lock a backup but never open one.
// The private key stays with the owner (on their own computer / USB), protected by a passphrase. So
// whoever runs the server (IT, the hosting company) can copy the backup files but cannot read them,
// and an off-site copy (e.g. the owner's Google Drive) holds only locked files.
//
// File layout: "PFBK1\n" | u16 length | AES key wrapped with RSA-OAEP-SHA256 | 12-byte IV | AES-256-GCM
// ciphertext | 16-byte tag. GCM also detects any change to the file.
// Only node: imports so plain Node scripts (scripts/*.mjs) can load this file.

const MAGIC = Buffer.from("PFBK1\n");
const OAEP = { padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" } as const;
export const ENC_SUFFIX = ".enc";

// A PEM public key from the env: the PEM itself (newlines may be written as \n) or its base64.
export function readPublicKey(raw: string | undefined): string | null {
  const v = (raw ?? "").trim();
  if (!v) return null;
  const pem = v.includes("BEGIN PUBLIC KEY") ? v.replace(/\\n/g, "\n") : Buffer.from(v, "base64").toString("utf8");
  const key = createPublicKey(pem); // throws on anything that is not a public key
  if (key.asymmetricKeyType !== "rsa" || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 3072) throw new Error("BACKUP_PUBLIC_KEY phải là khóa RSA từ 3072 bit (tạo bằng scripts/backup-keygen.mjs).");
  return pem;
}

export function newBackupKeyPair(passphrase: string): { publicKey: string; privateKey: string } {
  if (passphrase.length < 12) throw new Error("Mật khẩu khóa phải có ít nhất 12 ký tự.");
  return generateKeyPairSync("rsa", {
    modulusLength: 4096,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem", cipher: "aes-256-cbc", passphrase },
  });
}

function header(publicKeyPem: string) {
  const key = randomBytes(32), iv = randomBytes(12);
  const wrapped = publicEncrypt({ key: publicKeyPem, ...OAEP }, key);
  const len = Buffer.alloc(2);
  len.writeUInt16BE(wrapped.length);
  return { head: Buffer.concat([MAGIC, len, wrapped, iv]), cipher: createCipheriv("aes-256-gcm", key, iv) };
}

function unwrap(head: Buffer, privateKeyPem: string | KeyObject, passphrase: string) {
  if (!head.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error("Không phải tệp sao lưu đã mã hóa.");
  const len = head.readUInt16BE(MAGIC.length);
  const start = MAGIC.length + 2;
  const wrapped = head.subarray(start, start + len);
  const iv = head.subarray(start + len, start + len + 12);
  let key: Buffer;
  try {
    key = privateDecrypt(typeof privateKeyPem === "string" ? { key: privateKeyPem, passphrase, ...OAEP } : { key: privateKeyPem, ...OAEP }, wrapped);
  } catch {
    throw new Error("Sai khóa hoặc sai mật khẩu khóa.");
  }
  return { decipher: createDecipheriv("aes-256-gcm", key, iv), headLen: start + len + 12 };
}

export function isEncryptedBackup(path: string): boolean {
  const fd = openSync(path, "r");
  try {
    const b = Buffer.alloc(MAGIC.length);
    return readSync(fd, b, 0, b.length, 0) === b.length && b.equals(MAGIC);
  } finally {
    closeSync(fd);
  }
}

export function encryptBuffer(plain: Buffer, publicKeyPem: string): Buffer {
  const { head, cipher } = header(publicKeyPem);
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([head, body, cipher.getAuthTag()]);
}

export function decryptBuffer(data: Buffer, privateKeyPem: string, passphrase: string): Buffer {
  const { decipher, headLen } = unwrap(data, privateKeyPem, passphrase);
  if (data.length < headLen + 16) throw new Error("Tệp sao lưu bị cắt cụt.");
  decipher.setAuthTag(data.subarray(data.length - 16));
  try {
    return Buffer.concat([decipher.update(data.subarray(headLen, data.length - 16)), decipher.final()]);
  } catch {
    throw new Error("Tệp sao lưu đã bị sửa hoặc hỏng.");
  }
}

// Streaming versions for photo/video archives, which can be large.
export async function encryptFile(inPath: string, outPath: string, publicKeyPem: string): Promise<void> {
  await encryptStream(createReadStream(inPath), outPath, publicKeyPem);
}

export async function encryptStream(source: Readable, outPath: string, publicKeyPem: string): Promise<void> {
  const { head, cipher } = header(publicKeyPem);
  let headDone = false;
  const frame = new Transform({
    transform(chunk, _enc, cb) {
      if (!headDone) { headDone = true; this.push(head); }
      cb(null, chunk);
    },
    flush(cb) {
      if (!headDone) this.push(head);
      cb(null, cipher.getAuthTag()); // the cipher has finished by the time the next stage flushes
    },
  });
  try {
    await pipeline(source, cipher, frame, createWriteStream(outPath, { mode: FILE_MODE }));
  } catch (err) {
    rmSync(outPath, { force: true });
    throw err;
  }
}

export async function decryptFile(inPath: string, outPath: string, privateKeyPem: string | KeyObject, passphrase: string): Promise<void> {
  const size = statSync(inPath).size;
  const fd = openSync(inPath, "r");
  let headBuf: Buffer, tag: Buffer;
  try {
    headBuf = Buffer.alloc(Math.min(size, 4096));
    readSync(fd, headBuf, 0, headBuf.length, 0);
    tag = Buffer.alloc(16);
    readSync(fd, tag, 0, 16, Math.max(0, size - 16));
  } finally {
    closeSync(fd);
  }
  const { decipher, headLen } = unwrap(headBuf, privateKeyPem, passphrase);
  if (size < headLen + 16) throw new Error("Tệp sao lưu bị cắt cụt.");
  decipher.setAuthTag(tag);
  try {
    // An empty body has nothing to stream: finish the check directly.
    if (size === headLen + 16) { decipher.final(); writeFileSync(outPath, Buffer.alloc(0), { mode: FILE_MODE }); return; }
    await pipeline(createReadStream(inPath, { start: headLen, end: size - 17 }), decipher, createWriteStream(outPath, { mode: FILE_MODE }));
  } catch {
    rmSync(outPath, { force: true });
    throw new Error("Tệp sao lưu đã bị sửa hoặc hỏng.");
  }
}

// Photo/video backup as a MIRROR, not a nightly archive (load check 20/11/2026).
//
// The old backup tarred the whole photo folder every night and kept 14 archives: photos barely compress,
// so 100 orders/day (~18 GB of photos) meant ~250 GB of archives on the same disk, and ~18 GB pushed to
// Google Drive every night with nothing ever deleted there. Photos never change once written, so each one
// only needs to be backed up once:
//   - a new photo is copied (locked with the owner's key when BACKUP_PUBLIC_KEY is set) the first night
//     after it is written;
//   - a photo that left the live folder (retention purge, privacy erase) stays in the mirror for keepDays
//     more, in case it was removed by mistake, then is deleted from the mirror (and from Drive by rclone sync).
// The mirror is about the size of the live photo folder, whatever keepDays is.
//
// A small state file remembers since when each mirrored file has been missing from the live folder.

export const STATE_FILE = ".mirror-state.json";
const PART = ".part";
// A photo still being uploaded is written straight to its final path: leave very fresh files to the next run
// so a half-written file is never mirrored (the mirror never re-copies a file that already exists).
export const SETTLE_MS = 10 * 60_000;

type State = { missingSince: Record<string, string> };

function walk(root: string): Map<string, Stats> {
  const out = new Map<string, Stats>();
  if (!existsSync(root)) return out;
  const visit = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) visit(p);
      else if (e.isFile()) out.set(relative(root, p).split(sep).join("/"), statSync(p));
    }
  };
  visit(root);
  return out;
}

function readState(mirrorDir: string): State {
  try {
    const s = JSON.parse(readFileSync(join(mirrorDir, STATE_FILE), "utf8")) as State;
    return { missingSince: s.missingSince ?? {} };
  } catch {
    return { missingSince: {} };
  }
}

function pruneEmptyDirs(dir: string, root: string) {
  let d = dir;
  while (d !== root && d.startsWith(root) && existsSync(d) && readdirSync(d).length === 0) {
    rmSync(d, { recursive: true });
    d = dirname(d);
  }
}

export type MirrorResult = { added: number; addedBytes: number; removed: number; waiting: number; files: number; bytes: number };

// A night where this many mirrored files vanish at once is not normal retention (about 1/90 of the store goes
// per night): more likely the photo disk did not mount, or the folder was wiped. Stop instead of starting the
// countdown that would delete the backup copies too.
const MASS_LOSS_MIN_FILES = 20;
const MASS_LOSS_SHARE = 0.5;

export async function mirrorMedia(mediaDir: string, mirrorDir: string, opts: { publicKey?: string | null; keepDays: number; now?: Date; force?: boolean }): Promise<MirrorResult> {
  const now = opts.now ?? new Date();
  const suffix = opts.publicKey ? ENC_SUFFIX : "";
  mkdirSync(mirrorDir, { recursive: true, mode: DIR_MODE });
  const live = walk(mediaDir);
  const mirror = walk(mirrorDir);
  mirror.delete(STATE_FILE);
  // Leftovers of a run that stopped half-way are rewritten from scratch.
  for (const [rel] of mirror) if (rel.endsWith(PART)) { rmSync(join(mirrorDir, rel)); mirror.delete(rel); }

  const state = readState(mirrorDir);
  const liveTargets = new Set<string>();
  for (const rel of live.keys()) liveTargets.add(rel + suffix);
  // Same file under the other suffix (key turned on or off) still counts as present for this check.
  const stillThere = (rel: string) =>
    liveTargets.has(rel) || live.has(rel.endsWith(ENC_SUFFIX) ? rel.slice(0, -ENC_SUFFIX.length) : rel);
  let present = 0, newlyMissing = 0;
  for (const rel of mirror.keys()) {
    if (rel in state.missingSince) continue;
    present++;
    if (!stillThere(rel)) newlyMissing++;
  }
  if (!opts.force && newlyMissing > 0 && (live.size === 0 || (newlyMissing >= MASS_LOSS_MIN_FILES && newlyMissing > present * MASS_LOSS_SHARE))) {
    throw new Error(
      `Dừng sao lưu ảnh: ${newlyMissing}/${present} ảnh đã sao lưu không còn trong ${mediaDir}` +
      (live.size === 0 ? " (thư mục ảnh trống)" : "") +
      ". Có thể ổ ảnh chưa được gắn hoặc thư mục bị xóa. Bản sao lưu giữ nguyên. Kiểm tra rồi chạy lại;" +
      " nếu đúng là đã xóa có chủ ý thì chạy với BACKUP_MEDIA_FORCE=1.",
    );
  }

  let added = 0, addedBytes = 0;
  const wanted = new Set<string>();
  for (const [rel, st] of live) {
    const target = rel + suffix;
    wanted.add(target);
    if (mirror.has(target)) continue;
    if (now.getTime() - st.mtimeMs < SETTLE_MS) continue; // next run
    const out = join(mirrorDir, target);
    mkdirSync(dirname(out), { recursive: true, mode: DIR_MODE });
    if (opts.publicKey) await encryptFile(join(mediaDir, rel), out + PART, opts.publicKey);
    else { copyFileSync(join(mediaDir, rel), out + PART); chmodSync(out + PART, FILE_MODE); } // copyFile keeps the source's mode
    renameSync(out + PART, out);
    added++;
    addedBytes += st.size;
  }

  // Mirrored files with no live original: count the days they have been missing, delete after keepDays.
  // (A key turned on later also lands here: the old unlocked copies are replaced by locked ones and age out.)
  const missing: Record<string, string> = {};
  let removed = 0;
  for (const [rel] of mirror) {
    if (wanted.has(rel)) continue;
    const since = state.missingSince[rel] ?? now.toISOString();
    if (now.getTime() - Date.parse(since) >= opts.keepDays * 86_400_000) {
      const p = join(mirrorDir, rel);
      rmSync(p, { force: true });
      pruneEmptyDirs(dirname(p), mirrorDir);
      removed++;
    } else missing[rel] = since;
  }
  writeFileSync(join(mirrorDir, STATE_FILE + PART), JSON.stringify({ missingSince: missing }), { mode: FILE_MODE });
  renameSync(join(mirrorDir, STATE_FILE + PART), join(mirrorDir, STATE_FILE));

  const after = walk(mirrorDir);
  after.delete(STATE_FILE);
  let bytes = 0;
  for (const st of after.values()) bytes += st.size;
  return { added, addedBytes, removed, waiting: Object.keys(missing).length, files: after.size, bytes };
}

// Puts the mirror back into an EMPTY photo folder. Files that had already left the live folder at the last
// backup (purged or erased, kept only as a safety margin) are not brought back.
// includeGone brings those back too: for when the last backup ran after the photo folder was lost.
export async function restoreMedia(mirrorDir: string, mediaDir: string, key?: { privateKey: string; passphrase: string }, opts: { includeGone?: boolean } = {}): Promise<{ files: number }> {
  if (existsSync(mediaDir) && readdirSync(mediaDir).length > 0) throw new Error(`${mediaDir} không trống. Chuyển nó đi chỗ khác trước.`);
  const files = walk(mirrorDir);
  files.delete(STATE_FILE);
  const gone = new Set(opts.includeGone ? [] : Object.keys(readState(mirrorDir).missingSince));
  // Open the private key first: a wrong passphrase fails before anything is written.
  const unlocked: KeyObject | null = key ? openPrivateKey(key) : null;
  let n = 0;
  for (const rel of files.keys()) {
    if (gone.has(rel) || rel.endsWith(PART)) continue;
    const locked = rel.endsWith(ENC_SUFFIX);
    const out = join(mediaDir, locked ? rel.slice(0, -ENC_SUFFIX.length) : rel);
    mkdirSync(dirname(out), { recursive: true });
    if (locked) {
      if (!unlocked) throw new Error("Bản sao lưu ảnh đã khóa: cần khóa riêng (backup-private.pem) và mật khẩu.");
      await decryptFile(join(mirrorDir, rel), out, unlocked, "");
    } else copyFileSync(join(mirrorDir, rel), out);
    n++;
  }
  return { files: n };
}

function openPrivateKey(key: { privateKey: string; passphrase: string }): KeyObject {
  try {
    return createPrivateKey({ key: key.privateKey, passphrase: key.passphrase });
  } catch {
    throw new Error("Sai khóa hoặc sai mật khẩu khóa.");
  }
}

