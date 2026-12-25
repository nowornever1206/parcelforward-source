import { logError } from "@/server/log";
import { randomUUID } from "node:crypto";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { NextResponse, type NextRequest } from "next/server";
import { ServiceError, type Actor } from "@/server/audit";
import { CUSTOMER_DECLARE_PHOTOS, abandonUpload, assertCanUpload, recordMedia, startUpload, type Purpose } from "@/server/c/media";
import { linkGate, linkRefusal } from "@/server/c/limits";
import { clientKey } from "@/server/clientKey";
import { asActor, asCustomer, getDb, getSettings, num } from "@/server/db";
import { TooLargeError, blobMode, cMediaKey, cMediaPath, cOpaqueBlobKey, mediaType, removeFile, saveStream } from "@/server/mediaStore";
import { currentUser, customerSessionToken, linkDeviceCookie } from "@/server/session";
import { customerForSession, requireLinkLogin } from "@/server/c/customerAuth";
import { requireLinkDevice } from "@/server/c/linkDevice";
import { videoCapBytes } from "@/components/media/quality";

const PURPOSES: Purpose[] = ["declare", "seal_departure", "seal_arrival", "incident", "delivery", "pack", "inspect", "ellie_receipt", "other"];

// Upload a photo/video for an order or box. Two ways in:
//  - signed-in staff/driver/partner: ?owner=order:CODE|box:CODE&purpose=…
//    (the partner only knows the external box code; it is translated here, never shown back)
//  - customer: ?token=<link token>&purpose=declare (only while the order is still editable)
// The same checks run for each step. On Vercel (blob mode) the phone sends no file here:
//  1. header x-upload-step: prepare (+ x-file-size) → a token that can write only this one key, type and size
//  2. the phone uploads to the private Blob store with it
//  3. x-upload-step: finish (+ x-media-id) → the server reads the stored size and records the file
// Without blob mode, "prepare" answers mode "server" and the phone posts the file body here as before.

type Checked = {
  actor: Actor;
  owner: string;
  purpose: Purpose;
  mime: string;
  type: { kind: "photo" | "video"; ext: string };
  maxBytes: number;
  maxMb: number;
};

async function check(request: NextRequest): Promise<Checked> {
  const p = request.nextUrl.searchParams;
  const purpose = (p.get("purpose") ?? "other") as Purpose;
  if (!PURPOSES.includes(purpose)) throw new ServiceError("Loại tệp không hợp lệ.");
  const mime = (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  const type = mediaType(mime);
  if (!type) throw new ServiceError("Định dạng tệp không được hỗ trợ (ảnh JPG, PNG, WEBP, HEIC hoặc video WEBM, MP4, MOV).");
  const db = await getDb();

  const s = await getSettings(db);
  let maxMb = num(s, "max_upload_mb");

  let actor: Actor;
  let owner: string;
  const token = p.get("token");
  if (token) {
    // Same guessing limit as opening the link (wrong links counted per client address).
    const gate = await linkGate(db, token, await clientKey());
    if (gate.status === "locked" || gate.status === "closed") throw linkRefusal(gate);
    const code = gate.status === "ok" ? gate.code : null;
    if (!code || purpose !== "declare") throw new ServiceError("Link không hợp lệ hoặc đã hết hạn.", "auth");
    if (type.kind !== "photo") throw new ServiceError("Khách hàng chỉ tải ảnh chụp lên, không hỗ trợ video.");
    const cdb = asCustomer(db, code);
    const o = (await cdb.query<{ locked_at: unknown; status: string; erased_at: unknown }>(
      "select locked_at, status, erased_at from c_orders where code = $1",
      [code],
    )).rows[0];
    if (!o || o.erased_at || o.status === "cancelled") throw new ServiceError("Link không hợp lệ hoặc đơn đã hủy.", "forbidden");
    if (o.locked_at) throw new ServiceError("Thông tin đã khóa, không thêm ảnh được.", "forbidden");
    // After the first declaration only the customer's own browser may add photos (src/server/c/linkDevice.ts).
    const customer: Actor = { type: "customer", orderCode: code, method: "link" };
    await requireLinkDevice(cdb, code, await linkDeviceCookie(code), customer);
    await requireLinkLogin(db, code, await customerForSession(db, await customerSessionToken()));
    const existingCount = Number((await cdb.query<{ c: number }>("select count(*)::int as c from c_media where owner = $1 and purpose = 'declare' and purged_at is null", [`order:${code}`])).rows[0].c);
    if (existingCount >= CUSTOMER_DECLARE_PHOTOS) throw new ServiceError(`Mỗi đơn chỉ được tải tối đa ${CUSTOMER_DECLARE_PHOTOS} ảnh khai báo.`); // re-checked under a lock in recordMedia
    maxMb = Math.min(maxMb, 10);
    actor = customer;
    owner = `order:${code}`;
  } else {
    const user = await currentUser();
    if (!user) throw new ServiceError("Phiên đăng nhập đã hết hạn.", "auth");
    actor = user;
    const udb = asActor(db, user);
    owner = (p.get("owner") ?? "").toUpperCase().replace(/^ORDER:/, "order:").replace(/^BOX:/, "box:").replace(/^BAG:/, "bag:");
    if (owner.startsWith("box:")) {
      const b = (await udb.query<{ code: string }>("select code from c_boxes where code = $1 or ext_code = $1", [owner.slice(4)])).rows[0];
      if (!b || (user.role === "partner" && owner.slice(4) === b.code)) throw new ServiceError("Không tìm thấy hoặc bạn không có quyền xem.", "not_found");
      owner = `box:${b.code}`;
    } else if (owner.startsWith("bag:")) {
      const g = (await udb.query<{ code: string }>("select code from c_master_bags where code = $1 or ext_code = $1", [owner.slice(4)])).rows[0];
      if (!g) throw new ServiceError("Không tìm thấy hoặc bạn không có quyền xem.", "not_found");
      owner = `bag:${g.code}`;
    }
    if (!/^(order|box|bag):/.test(owner)) throw new ServiceError("Thiếu đơn, thùng hoặc bao tổng.");
    // Authorize BEFORE blob prepare or disk stream to prevent cross-agency write tokens & box enumeration.
    await assertCanUpload(db, user, owner, purpose);
  }
  // A video can be at most what the longest in-app recording makes (src/components/media/quality.ts).
  if (type.kind === "video") maxMb = Math.min(maxMb, Math.ceil(videoCapBytes(num(s, "max_video_seconds")) / (1024 * 1024)));
  return { actor, owner, purpose, mime, type, maxBytes: maxMb * 1024 * 1024, maxMb };
}

const fileNameOf = (request: NextRequest, c: Checked) => {
  const raw = request.headers.get("x-file-name");
  if (!raw) return `${c.type.kind}.${c.type.ext}`;
  try {
    return decodeURIComponent(raw).slice(0, 200);
  } catch {
    return raw.slice(0, 200);
  }
};

function blobPathnameFor(c: Checked, id: string): string {
  // Blind shipping: never embed internal box code or agency prefix in Blob pathnames returned to partners.
  if (c.actor.type === "staff" && c.actor.role === "partner") return cOpaqueBlobKey(id, c.type.ext);
  return cMediaKey(c.owner, id, c.type.ext);
}

export async function POST(request: NextRequest) {
  let path: string | null = null;
  // Unit 03: set once the stored file exists; a failure after that deletes it (never a recorded file).
  let orphan: string | null = null;
  let actor: Actor | null = null;
  try {
    const step = request.headers.get("x-upload-step");
    if (step === "prepare" && !blobMode()) return NextResponse.json({ ok: true, mode: "server" });
    const c = await check(request);
    actor = c.actor;
    const db = asActor(await getDb(), c.actor);

    if (step === "prepare") {
      const size = Number(request.headers.get("x-file-size") ?? 0);
      if (!(size > 0)) throw new ServiceError("Tệp trống.");
      if (size > c.maxBytes) throw new ServiceError(`Tệp quá lớn. Tối đa ${c.maxMb} MB.`);
      const id = randomUUID();
      const pathname = blobPathnameFor(c, id);
      await startUpload(db, { id, owner: c.owner, ext: c.type.ext });
      const { generateClientTokenFromReadWriteToken } = await import("@vercel/blob/client");
      const clientToken = await generateClientTokenFromReadWriteToken({
        pathname,
        allowedContentTypes: [c.mime],
        maximumSizeInBytes: c.maxBytes,
        validUntil: Date.now() + 30 * 60 * 1000,
        addRandomSuffix: false,
        allowOverwrite: false,
      });
      return NextResponse.json({ ok: true, mode: "blob", id, pathname, clientToken });
    }

    const clientAt = request.headers.get("x-client-at");

    if (step === "finish") {
      if (!blobMode()) throw new ServiceError("Không có kho tệp.");
      const id = request.headers.get("x-media-id") ?? "";
      if (!/^[0-9a-f-]{36}$/.test(id)) throw new ServiceError("Mã tệp không hợp lệ.");
      const { head } = await import("@vercel/blob");
      const stored = await head(blobPathnameFor(c, id)).catch(() => null);
      if (!stored || stored.size === 0) throw new ServiceError("Chưa thấy tệp trong kho. Thử tải lại.");
      orphan = id;
      await recordMedia(db, c.actor, { id, owner: c.owner, purpose: c.purpose, kind: c.type.kind, fileName: fileNameOf(request, c), mime: c.mime, sizeBytes: stored.size, clientAt });
      return NextResponse.json({ ok: true, id });
    }

    if (blobMode()) throw new ServiceError("Tải tệp qua bước chuẩn bị (prepare).");
    if (!request.body) throw new ServiceError("Tệp trống.");
    if (Number(request.headers.get("content-length") ?? 0) > c.maxBytes) throw new ServiceError(`Tệp quá lớn. Tối đa ${c.maxMb} MB.`);
    const id = randomUUID();
    await startUpload(db, { id, owner: c.owner, ext: c.type.ext });
    orphan = id;
    path = cMediaPath(c.owner, id, c.type.ext);
    const size = await saveStream(request.body as unknown as WebReadableStream<Uint8Array>, path, c.maxBytes);
    if (size === 0) throw new ServiceError("Tệp trống.");
    await recordMedia(db, c.actor, { id, owner: c.owner, purpose: c.purpose, kind: c.type.kind, fileName: fileNameOf(request, c), mime: c.mime, sizeBytes: size, clientAt });
    return NextResponse.json({ ok: true, id });
  } catch (err) {
    if (path) removeFile(path);
    if (orphan && actor) await getDb().then((db) => abandonUpload(asActor(db, actor!), orphan!)).catch(() => undefined); // else the sweep removes it
    if (err instanceof TooLargeError) return NextResponse.json({ ok: false, error: "Tệp quá lớn so với giới hạn." }, { status: 413 });
    if (err instanceof ServiceError) {
      const status = err.code === "auth" ? 401 : err.code === "forbidden" ? 403 : err.code === "not_found" ? 404 : 400;
      return NextResponse.json({ ok: false, error: err.message }, { status });
    }
    logError("api/c-media", err);
    return NextResponse.json({ ok: false, error: "Tải lên thất bại. Thử lại." }, { status: 500 });
  }
}
