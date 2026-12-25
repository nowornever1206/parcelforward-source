// @vitest-environment node
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { STATE_FILE, mirrorMedia, newBackupKeyPair, restoreMedia } from "@/server/backup";

// Photo backup as a mirror (20/11/2026): the nightly full archive of every photo, kept 14 times, would have
// needed ~250 GB at 100 orders/day. Each photo must be backed up once, and removed photos must age out.
const DAY = 86_400_000;
const T0 = new Date("2026-11-20T19:30:00Z");
let root: string, media: string, mirror: string;
let keys: { publicKey: string; privateKey: string };
const PASS = "mat-khau-khoa-thu-123";

beforeAll(() => { keys = newBackupKeyPair(PASS); }, 30_000);
afterEach(() => rmSync(root, { recursive: true, force: true }));
const setup = () => {
  root = mkdtempSync(join(tmpdir(), "pf-mirror-"));
  media = join(root, "media");
  mirror = join(root, "backups", "media");
  mkdirSync(media);
};
// A photo taken at `at` (its file time), with distinct bytes.
const photo = (rel: string, at: Date, body = `anh ${rel} ${"x".repeat(2000)}`) => {
  const p = join(media, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, body);
  utimesSync(p, at, at);
};
const files = (dir: string): string[] => {
  const out: string[] = [];
  const visit = (d: string, pre: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) visit(join(d, e.name), `${pre}${e.name}/`);
      else out.push(pre + e.name);
    }
  };
  if (existsSync(dir)) visit(dir, "");
  return out.filter((f) => f !== STATE_FILE).sort();
};
const night = (n: number) => new Date(T0.getTime() + n * DAY);

describe("photo backup mirror", () => {
  test("each photo is copied once; later nights copy only the new ones", async () => {
    setup();
    photo("PF001/a.jpg", night(-1));
    photo("box/BX1/b.jpg", night(-1));
    const r1 = await mirrorMedia(media, mirror, { keepDays: 14, now: night(0) });
    expect(r1).toMatchObject({ added: 2, removed: 0, files: 2 });
    expect(files(mirror)).toEqual(["PF001/a.jpg", "box/BX1/b.jpg"]);
    expect(readFileSync(join(mirror, "PF001/a.jpg"), "utf8")).toBe(readFileSync(join(media, "PF001/a.jpg"), "utf8"));

    expect((await mirrorMedia(media, mirror, { keepDays: 14, now: night(1) })).added).toBe(0);
    photo("PF002/c.jpg", night(1.5));
    expect(await mirrorMedia(media, mirror, { keepDays: 14, now: night(2) })).toMatchObject({ added: 1, files: 3 });
  });

  test("a file still being uploaded (just written) waits for the next night", async () => {
    setup();
    photo("PF001/a.jpg", new Date(night(0).getTime() - 60_000));
    expect((await mirrorMedia(media, mirror, { keepDays: 14, now: night(0) })).added).toBe(0);
    expect((await mirrorMedia(media, mirror, { keepDays: 14, now: night(1) })).added).toBe(1);
  });

  test("a photo that left the live folder stays keepDays more, then goes; one that comes back is kept", async () => {
    setup();
    photo("PF001/a.jpg", night(-1));
    photo("PF002/b.jpg", night(-1));
    photo("PF003/c.jpg", night(-1));
    await mirrorMedia(media, mirror, { keepDays: 14, now: night(0) });
    rmSync(join(media, "PF001"), { recursive: true }); // retention purge
    rmSync(join(media, "PF002/b.jpg")); // removed by mistake...
    expect(await mirrorMedia(media, mirror, { keepDays: 14, now: night(1) })).toMatchObject({ removed: 0, waiting: 2, files: 3 });
    photo("PF002/b.jpg", night(-1)); // ...and put back
    expect(await mirrorMedia(media, mirror, { keepDays: 14, now: night(10) })).toMatchObject({ removed: 0, waiting: 1, added: 0 });
    expect(await mirrorMedia(media, mirror, { keepDays: 14, now: night(15) })).toMatchObject({ removed: 1, waiting: 0, files: 2 });
    expect(files(mirror)).toEqual(["PF002/b.jpg", "PF003/c.jpg"]);
    expect(existsSync(join(mirror, "PF001"))).toBe(false); // empty folders go too
  });

  test("months of work: the mirror stays the size of the live folder plus the safety margin", async () => {
    setup();
    const perDay = 5, retentionDays = 30, keepDays = 14;
    let maxMirror = 0, maxLive = 0;
    for (let d = 0; d < 90; d++) {
      for (let i = 0; i < perDay; i++) photo(`PF${d}-${i}/p.jpg`, night(d - 0.5));
      if (d >= retentionDays) for (let i = 0; i < perDay; i++) rmSync(join(media, `PF${d - retentionDays}-${i}`), { recursive: true });
      const r = await mirrorMedia(media, mirror, { keepDays, now: night(d) });
      maxMirror = Math.max(maxMirror, r.files);
      maxLive = Math.max(maxLive, files(media).length);
    }
    expect(maxLive).toBe(retentionDays * perDay);
    expect(maxMirror).toBe((retentionDays + keepDays) * perDay); // not 90 days' worth, not 14 copies
  }, 60_000);

  test("locked with the owner's key: unreadable in the backup, identical after restore, gone photos not restored", async () => {
    setup();
    photo("PF001/a.jpg", night(-1), "noi dung anh PF001 that");
    photo("PF002/v.mp4", night(-1), Buffer.alloc(300_000, 7).toString("binary"));
    photo("PF003/c.jpg", night(-1));
    await mirrorMedia(media, mirror, { publicKey: keys.publicKey, keepDays: 14, now: night(0) });
    expect(files(mirror)).toEqual(["PF001/a.jpg.enc", "PF002/v.mp4.enc", "PF003/c.jpg.enc"]);
    expect(readFileSync(join(mirror, "PF001/a.jpg.enc")).includes("noi dung anh")).toBe(false);
    rmSync(join(media, "PF003"), { recursive: true }); // purged before the last backup
    await mirrorMedia(media, mirror, { publicKey: keys.publicKey, keepDays: 14, now: night(1) });

    const back = join(root, "restored");
    await expect(restoreMedia(mirror, back, { privateKey: keys.privateKey, passphrase: "sai" })).rejects.toThrow("Sai khóa");
    expect(files(back)).toEqual([]);
    expect(await restoreMedia(mirror, back, { privateKey: keys.privateKey, passphrase: PASS })).toEqual({ files: 2 });
    expect(files(back)).toEqual(["PF001/a.jpg", "PF002/v.mp4"]);
    for (const f of files(back)) expect(readFileSync(join(back, f)).equals(readFileSync(join(media, f)))).toBe(true);
    await expect(restoreMedia(mirror, back, { privateKey: keys.privateKey, passphrase: PASS })).rejects.toThrow("không trống");
    await expect(restoreMedia(mirror, join(root, "r2"))).rejects.toThrow("cần khóa riêng");
  });

  test("turning the key on later: photos get locked copies and the unlocked ones age out", async () => {
    setup();
    photo("PF001/a.jpg", night(-1));
    await mirrorMedia(media, mirror, { keepDays: 14, now: night(0) });
    expect(await mirrorMedia(media, mirror, { publicKey: keys.publicKey, keepDays: 14, now: night(1) })).toMatchObject({ added: 1, waiting: 1 });
    await mirrorMedia(media, mirror, { publicKey: keys.publicKey, keepDays: 14, now: night(16) });
    expect(files(mirror)).toEqual(["PF001/a.jpg.enc"]);
  });

  test("a run that stopped half-way leaves no half file behind", async () => {
    setup();
    photo("PF001/a.jpg", night(-1));
    mkdirSync(join(mirror, "PF001"), { recursive: true });
    writeFileSync(join(mirror, "PF001/a.jpg.part"), "nua");
    expect((await mirrorMedia(media, mirror, { keepDays: 14, now: night(0) })).added).toBe(1);
    expect(files(mirror)).toEqual(["PF001/a.jpg"]);
  });

  // Audit 21/11/2026: one night on an empty photo folder (disk not mounted, folder wiped) used to mark every
  // backup copy as "left the store": restore gave 0 photos and keepDays later the mirror and Drive were wiped.
  test("an empty or mostly vanished photo folder stops the backup and leaves the mirror alone", async () => {
    setup();
    for (let i = 0; i < 40; i++) photo(`PF${i}/p.jpg`, night(-1));
    await mirrorMedia(media, mirror, { keepDays: 14, now: night(0) });
    const stateBefore = readFileSync(join(mirror, STATE_FILE), "utf8");

    rmSync(media, { recursive: true });
    mkdirSync(media); // the mount point is there, the disk is not
    await expect(mirrorMedia(media, mirror, { keepDays: 14, now: night(1) })).rejects.toThrow("Dừng sao lưu ảnh: 40/40");
    expect(readFileSync(join(mirror, STATE_FILE), "utf8")).toBe(stateBefore);
    expect(files(mirror)).toHaveLength(40);

    for (let i = 0; i < 10; i++) photo(`PF${i}/p.jpg`, night(-1)); // only a quarter came back
    await expect(mirrorMedia(media, mirror, { keepDays: 14, now: night(16) })).rejects.toThrow("30/40");
    expect(files(mirror)).toHaveLength(40);

    // Restore still has everything, and with includeGone also what an earlier forced run marked as gone.
    expect(await mirrorMedia(media, mirror, { keepDays: 14, now: night(17), force: true })).toMatchObject({ removed: 0, waiting: 30 });
    expect(await restoreMedia(mirror, join(root, "r1"))).toEqual({ files: 10 });
    expect(await restoreMedia(mirror, join(root, "r2"), undefined, { includeGone: true })).toEqual({ files: 40 });
  });

  test("normal nightly retention (a small share of photos leaving) is not mistaken for a lost disk", async () => {
    setup();
    for (let i = 0; i < 100; i++) photo(`PF${i}/p.jpg`, night(-1));
    await mirrorMedia(media, mirror, { keepDays: 14, now: night(0) });
    for (let i = 0; i < 30; i++) rmSync(join(media, `PF${i}`), { recursive: true });
    expect(await mirrorMedia(media, mirror, { keepDays: 14, now: night(1) })).toMatchObject({ waiting: 30, files: 100 });
  });
});
