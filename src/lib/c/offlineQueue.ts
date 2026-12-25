import { deleteOpPhoto, saveOpPhoto } from "./offlinePhotoStore";

// Chronological Offline-First scan queue for field warehouse & handover operations (spec 3.B).

export const OFFLINE_QUEUE_KEY = "c_offline_scan_queue_v1";
export const OFFLINE_QUEUE_EVENT = "c-offline-queue-changed";
export const OFFLINE_QUEUE_ADDED_EVENT = "c-offline-queue-added";

// Unit 08: every action a phone may need while offline. Each carries only codes and ids the user scanned or
// typed; the server re-reads the state and the signed-in account when the op is replayed.
export type OfflinePayload =
  | { kind: "handover_receive"; handoverId: number; code: string; sealNo?: string }
  | { kind: "handover_confirm"; handoverId: number; allowMissing: boolean }
  | { kind: "box_add"; boxCode: string; orderOrParcelCode: string; parcels: number }
  | { kind: "bag_add"; bagCode: string; boxCode: string }
  | { kind: "box_seal"; boxCode: string; sealNo: string }
  | { kind: "bag_seal"; bagCode: string; sealNo: string }
  | { kind: "pickup"; orderCode: string; pin: string; parcels: string[] }
  | { kind: "incident"; subject: string; incidentType: string; note: string };

// photoUrl: the op's photo waits in IndexedDB under the op id and is uploaded to this URL first; mediaId is
// set once it is uploaded (or when the photo went up before the network dropped).
// conflict: the server refused the op; it waits in "Cần xử lý" for the user instead of being dropped.
export type OfflineMeta = { id: string; queuedAt: string; seq?: number; ownerId?: number; attempts: number; lastError?: string; conflict?: boolean; mediaId?: string; photoUrl?: string };
export type OfflineScanItem = OfflinePayload & OfflineMeta;
export type NewOfflineScanInput = OfflinePayload & { queuedAt?: string; id?: string; mediaId?: string; photoUrl?: string };

// The signed-in account on this phone (set by OfflineSyncBar). Scans are stamped with it and only that
// account sends them, so someone else logging in on the same phone never sends them under their own name.
let currentOwner: number | undefined;
export function setOfflineQueueOwner(userId: number | undefined) {
  currentOwner = userId;
}
const mine = (it: OfflineScanItem) => (currentOwner === undefined ? true : it.ownerId === currentOwner);

// "u<user>-" prefix: the server refuses an op made by another account (claimClientOp).
export function newOpId(): string {
  const id = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `q-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  return currentOwner === undefined ? id : `u${currentOwner}-${id}`;
}

// Same action on the same thing already waiting: keep the first one (double scan, double tap).
function dedupKey(p: OfflinePayload): string | null {
  switch (p.kind) {
    case "handover_receive": return `hr:${p.handoverId}:${p.code}`;
    case "handover_confirm": return `hc:${p.handoverId}`;
    case "box_add": return `ba:${p.boxCode}:${p.orderOrParcelCode}`;
    case "bag_add": return `bg:${p.bagCode}:${p.boxCode}`;
    case "box_seal": return `bs:${p.boxCode}`;
    case "bag_seal": return `gs:${p.bagCode}`;
    case "pickup": return `pk:${p.orderCode}`;
    case "incident": return null; // several incidents on one subject are allowed
  }
}

// One line in plain Vietnamese naming the op, for the sync bar and the "Cần xử lý" list.
export function describeOp(p: OfflinePayload): string {
  switch (p.kind) {
    case "handover_receive": return `Nhận ${p.code} (bàn giao #${p.handoverId})`;
    case "handover_confirm": return `Xác nhận bàn giao #${p.handoverId}`;
    case "box_add": return `Bỏ ${p.orderOrParcelCode} vào thùng ${p.boxCode}`;
    case "bag_add": return `Đưa thùng ${p.boxCode} vào bao tổng ${p.bagCode}`;
    case "box_seal": return `Niêm phong thùng ${p.boxCode}`;
    case "bag_seal": return `Niêm phong bao tổng ${p.bagCode}`;
    case "pickup": return `Nhận ${p.parcels.length} kiện của đơn ${p.orderCode}`;
    case "incident": return `Báo sự cố ${p.subject.split(":")[1] ?? p.subject}`;
  }
}

const EMPTY_LIST: OfflineScanItem[] = [];
let cachedRaw: string | null = null;
let cachedParsed: OfflineScanItem[] = EMPTY_LIST;
let cachedOwner: number | undefined;

function getStorage(explicit?: Storage): Storage | null {
  if (explicit) return explicit;
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function notifyChange() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(OFFLINE_QUEUE_EVENT));
  }
}

// Original order: client time, then the per-phone sequence for ops made within the same millisecond.
function sortChronological(items: OfflineScanItem[]): OfflineScanItem[] {
  return [...items].sort((a, b) => a.queuedAt.localeCompare(b.queuedAt) || (a.seq ?? 0) - (b.seq ?? 0));
}

function readRawList(storage: Storage | null): OfflineScanItem[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(OFFLINE_QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? sortChronological(parsed as OfflineScanItem[]) : [];
  } catch {
    return [];
  }
}

function writeList(storage: Storage | null, items: OfflineScanItem[]) {
  if (!storage) return;
  const sorted = sortChronological(items);
  const json = JSON.stringify(sorted);
  storage.setItem(OFFLINE_QUEUE_KEY, json);
  if (typeof window !== "undefined" && storage === getStorage()) {
    cachedRaw = null; // recomputed (and filtered to the signed-in account) on the next read
  }
  notifyChange();
}

export function listOfflineQueue(storage?: Storage): OfflineScanItem[] {
  const st = getStorage(storage);
  if (!st) return EMPTY_LIST;
  if (!storage) {
    try {
      const raw = st.getItem(OFFLINE_QUEUE_KEY);
      if (raw === cachedRaw && cachedOwner === currentOwner) return cachedParsed;
      cachedRaw = raw;
      cachedOwner = currentOwner;
      cachedParsed = raw ? sortChronological(JSON.parse(raw) as OfflineScanItem[]).filter(mine) : EMPTY_LIST;
      return cachedParsed;
    } catch {
      return EMPTY_LIST;
    }
  }
  return readRawList(st).filter(mine);
}

export function subscribeOfflineQueue(callback: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(OFFLINE_QUEUE_EVENT, callback);
  window.addEventListener("storage", callback);
  return () => {
    window.removeEventListener(OFFLINE_QUEUE_EVENT, callback);
    window.removeEventListener("storage", callback);
  };
}

export function getOfflineQueueServerSnapshot(): OfflineScanItem[] {
  return EMPTY_LIST;
}

export function enqueueOfflineScan(
  input: NewOfflineScanInput,
  storage?: Storage,
): { added: boolean; item: OfflineScanItem } {
  const st = getStorage(storage);
  const current = readRawList(st);
  const key = dedupKey(input);
  const existing = key === null ? undefined : current.find((it) => mine(it) && !it.conflict && dedupKey(it) === key);
  if (existing) return { added: false, item: existing };

  const { queuedAt, id, ...rest } = input;
  const item = {
    ...rest,
    id: id ?? newOpId(),
    ownerId: currentOwner,
    queuedAt: queuedAt ?? new Date().toISOString(),
    seq: current.reduce((m, it) => Math.max(m, it.seq ?? 0), 0) + 1,
    attempts: 0,
  } as OfflineScanItem;
  writeList(st, [...current, item]);
  if (typeof window !== "undefined") window.dispatchEvent(new Event(OFFLINE_QUEUE_ADDED_EVENT));
  return { added: true, item };
}

// Unit 10a: the customer's 6-digit pickup code must not stay on a shared phone after logout. Queued pickups keep
// their scans but lose the code and wait in "Cần xử lý" (re-open the order and scan the customer's QR again).
// A sent op is removed as soon as the server accepts it, so this is the only place a code can linger.
export const PIN_FORGOTTEN = "Mã nhận hàng đã xóa khi đăng xuất. Mở lại đơn và quét mã của khách.";
export function forgetOfflinePins(storage?: Storage): void {
  // The PIN a scanned pickup QR left for the pickup page (ScanRouter) goes too (review 2026-12-06).
  if (typeof sessionStorage !== "undefined") for (const k of Object.keys(sessionStorage)) if (k.startsWith("pf_pin:")) sessionStorage.removeItem(k);
  const st = getStorage(storage);
  const current = readRawList(st);
  if (!current.some((it) => it.kind === "pickup" && it.pin)) return;
  writeList(st, current.map((it) => (it.kind === "pickup" && it.pin ? { ...it, pin: "", conflict: true, lastError: PIN_FORGOTTEN } : it)));
}

// "Thử lại" on an item in "Cần xử lý": it goes back into the replay at its original place.
export function retryOfflineScan(id: string, storage?: Storage): void {
  const st = getStorage(storage);
  writeList(st, readRawList(st).map((it) => (it.id === id ? { ...it, conflict: false } : it)));
}

export function removeOfflineScan(id: string, storage?: Storage): void {
  const st = getStorage(storage);
  const current = readRawList(st);
  const next = current.filter((it) => it.id !== id);
  if (next.length !== current.length) writeList(st, next);
}

// The box, bag or handover an op acts on. A closing op (seal, confirm) must not run after an earlier op on the
// same thing was refused: a box sealed without the parcels whose add was refused, a handover confirmed without a scan.
function targetOf(p: OfflinePayload): string | null {
  switch (p.kind) {
    case "handover_receive": case "handover_confirm": return `h:${p.handoverId}`;
    case "box_add": case "box_seal": return `b:${p.boxCode}`;
    case "bag_add": case "bag_seal": return `g:${p.bagCode}`;
    default: return null;
  }
}
// A plain confirm needs no wait: the server refuses it while anything is missing. Only "accept short" could close
// the handover over a refused scan.
const closes = (p: OfflinePayload) => p.kind === "box_seal" || p.kind === "bag_seal" || (p.kind === "handover_confirm" && p.allowMissing);
export const AFTER_REFUSED = "Chưa gửi: một bước trước trên cùng thùng / bao / bàn giao bị từ chối. Xử lý bước đó, rồi bấm Thử lại cho bước này.";

// Replays queued ops oldest first, one at a time. Storage is re-read around every item and only that item is
// removed or updated, so an op queued while a flush is running is never overwritten. A hard error (no
// connection, session expired, server fault: thrown or `hard`) stops the flush and every later op keeps its
// place. A refusal by the server (state changed, no longer allowed) is a conflict: the op is kept in
// "Cần xử lý" with the reason and the flush goes on, since the server re-checks each later op on its own.
// Each op carries its id to the server, which ignores a repeat. `save` stores progress on the op (media id).
export async function flushOfflineQueue(
  executor: (item: OfflineScanItem, save: (patch: Partial<OfflineMeta>) => void) => Promise<{ ok: boolean; error?: string; hard?: boolean }>,
  storage?: Storage,
): Promise<{ synced: number; failed: number }> {
  const st = getStorage(storage);
  const snapshot = readRawList(st).filter((it) => mine(it) && !it.conflict);
  if (!snapshot.length) return { synced: 0, failed: 0 };

  let synced = 0;
  let failed = 0;
  const update = (id: string, patch: Partial<OfflineMeta> | null) => {
    const current = readRawList(st);
    writeList(st, patch ? current.map((it) => (it.id === id ? { ...it, ...patch } : it)) : current.filter((it) => it.id !== id));
  };

  const refused = new Set<string>(); // things with a refused op in this run: their seal / confirm waits
  for (const item of snapshot) {
    const target = targetOf(item);
    if (target && closes(item) && refused.has(target)) {
      failed++;
      update(item.id, { lastError: AFTER_REFUSED, conflict: true });
      continue;
    }
    let res: { ok: boolean; error?: string; hard?: boolean };
    try {
      res = await executor(item, (patch) => update(item.id, patch));
    } catch (err) {
      res = { ok: false, hard: true, error: err instanceof Error ? err.message : "Lỗi kết nối." };
    }
    if (res.ok) {
      synced++;
      update(item.id, null);
      continue;
    }
    failed++;
    update(item.id, { attempts: item.attempts + 1, lastError: res.error || "Không đồng bộ được.", ...(res.hard ? {} : { conflict: true }) });
    if (res.hard) break;
    if (target) refused.add(target);
  }
  return { synced, failed };
}

// Sends a scan now, or keeps it for later when the phone is offline or the request does not get through
// (Wi-Fi without internet reports "online"). The same id goes with both, so if the lost request did reach
// the server, the later resend is ignored there instead of being applied twice.
export async function sendOrQueue<R extends { ok: boolean }>(
  input: NewOfflineScanInput,
  send: (opId: string) => Promise<R>,
  storage?: Storage,
): Promise<{ queued: true } | { queued: false; result: R }> {
  const id = newOpId();
  // Older scans still waiting go first: a live Confirm or Seal must not overtake them.
  const waiting = listOfflineQueue(storage).some((it) => !it.conflict);
  if (waiting || (typeof navigator !== "undefined" && !navigator.onLine)) {
    enqueueOfflineScan({ ...input, id }, storage);
    return { queued: true };
  }
  try {
    return { queued: false, result: await send(id) };
  } catch {
    enqueueOfflineScan({ ...input, id }, storage);
    return { queued: true };
  }
}

// An op whose photo could not be uploaded (offline): the photo is kept in IndexedDB under the op id and the op
// is queued; the replay uploads the photo first and sends its media id with the op. With a photo already
// uploaded (mediaId in the input) this is plain sendOrQueue.
export async function sendOrQueueWithPhoto<R extends { ok: boolean }>(
  input: NewOfflineScanInput,
  photo: { file: Blob; name: string; url: string } | null,
  send: (opId: string) => Promise<R>,
): Promise<{ queued: true } | { queued: false; result: R }> {
  if (!photo) return sendOrQueue(input, send);
  const id = newOpId();
  if (!(await saveOpPhoto(id, photo.file, photo.name))) throw new Error("Bộ nhớ máy đầy hoặc không dùng được, chưa lưu được ảnh. Kết nối mạng rồi làm lại.");
  const r = enqueueOfflineScan({ ...input, id, photoUrl: photo.url });
  if (!r.added) await deleteOpPhoto(id);
  return { queued: true };
}

// ui-context "Error" state for an op kept on the phone.
export const QUEUED_MESSAGE = "Mất mạng — thao tác đã lưu trên máy, sẽ gửi khi có mạng.";

// Turns send-or-queue into one result for useServerAction: queued, or the server's answer.
export async function queuedResult<T>(
  p: Promise<{ queued: true } | { queued: false; result: { ok: true; data: T } | { ok: false; error: string } }>,
): Promise<{ ok: true; data: { queued: boolean; data?: T } } | { ok: false; error: string }> {
  try {
    const r = await p;
    if (r.queued) return { ok: true, data: { queued: true } };
    return r.result.ok ? { ok: true, data: { queued: false, data: r.result.data } } : { ok: false, error: r.result.error };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Không lưu được thao tác." };
  }
}
