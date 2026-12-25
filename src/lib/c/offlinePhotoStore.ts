// IndexedDB Offline-First photo buffer (Spec 3.B + EGM #2/#3/#9 hardened):
// When a phone loses signal inside a closed warehouse or on a truck, captured photos are stored
// durably in IndexedDB with their real capture timestamp (queuedAt -> x-client-at) and uploaded
// automatically when back online, notifying mounted <PhotoUpload> controls with the synced mediaId.

const DB_NAME = "pf_offline_photos_v1";
const STORE_NAME = "photos";
export const OFFLINE_PHOTO_EVENT = "c-offline-photos-changed";
export const OFFLINE_PHOTO_SYNCED_EVENT = "c-offline-photo-synced";

export type OfflinePhotoEntry = {
  id: string;
  url: string;
  fileName: string;
  mime: string;
  blob: Blob;
  queuedAt: string;
  ownerId: number;
  lastError?: string;
  forOp?: boolean; // unit 08: belongs to a queued op (id = op id); uploaded by that op's replay, not by the photo flush
};

let currentPhotoOwner: number | undefined;
export function setOfflinePhotoOwner(userId: number | undefined) {
  currentPhotoOwner = userId;
}

function notifyPhotos() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(OFFLINE_PHOTO_EVENT));
}

function notifyPhotoSynced(url: string, mediaId: string) {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent<{ url: string; id: string }>(OFFLINE_PHOTO_SYNCED_EVENT, { detail: { url, id: mediaId } }));
  }
}

function openDb(): Promise<IDBDatabase | null> {
  if (typeof window === "undefined" || !("indexedDB" in window)) return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: "id" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function enqueueOfflinePhoto(url: string, file: File | Blob, fileName: string): Promise<OfflinePhotoEntry | null> {
  // Never store unowned photos (prevents shared-device cross-user leakage or permanently orphaned blobs).
  if (currentPhotoOwner === undefined) return null;
  const db = await openDb();
  if (!db) return null;
  const entry: OfflinePhotoEntry = {
    id: typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `ph-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    url,
    fileName,
    mime: file.type || "image/jpeg",
    blob: file,
    queuedAt: new Date().toISOString(),
    ownerId: currentPhotoOwner,
  };
  let wrote = false;
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put(entry);
      tx.oncomplete = () => { wrote = true; resolve(); };
      tx.onerror = () => reject(tx.error ?? new Error("IndexedDB write failed"));
      tx.onabort = () => reject(tx.error ?? new Error("IndexedDB write aborted"));
    });
  } catch {
    db.close();
    return null;
  }
  db.close();
  if (!wrote) return null;
  notifyPhotos();
  return entry;
}

export async function listOfflinePhotos(): Promise<OfflinePhotoEntry[]> {
  // Strictly require an active ownerId (never expose other users' photos when logged out / uninitialized).
  if (currentPhotoOwner === undefined) return [];
  const owner = currentPhotoOwner;
  const db = await openDb();
  if (!db) return [];
  const all = await new Promise<OfflinePhotoEntry[]>((resolve) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const req = tx.objectStore(STORE_NAME).getAll();
    req.onsuccess = () => resolve((req.result as OfflinePhotoEntry[]) ?? []);
    req.onerror = () => resolve([]);
  });
  db.close();
  return all
    .filter((x) => x.ownerId === owner && !x.forOp)
    .sort((a, b) => a.queuedAt.localeCompare(b.queuedAt));
}

async function savePhotoError(entry: OfflinePhotoEntry, message: string): Promise<void> {
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).put({ ...entry, lastError: message });
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
    tx.onabort = () => resolve();
  });
  db.close();
  notifyPhotos();
}

export async function removeOfflinePhoto(id: string): Promise<void> {
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
    tx.onabort = () => resolve();
  });
  db.close();
  notifyPhotos();
}

export async function flushOfflinePhotos(
  uploadFn: (url: string, file: File, queuedAt: string) => Promise<{ ok: true; id: string } | { ok: false; error: string; status?: number; transient: boolean }>,
): Promise<{ synced: number; failed: number; authExpired: boolean }> {
  const items = await listOfflinePhotos();
  let synced = 0;
  let failed = 0;
  let authExpired = false;
  for (const item of items) {
    try {
      const f = new File([item.blob], item.fileName, { type: item.mime, lastModified: new Date(item.queuedAt).getTime() });
      const res = await uploadFn(item.url, f, item.queuedAt);
      if (res.ok) {
        await removeOfflinePhoto(item.id);
        notifyPhotoSynced(item.url, res.id);
        synced += 1;
      } else if (res.status === 401) {
        // Session expired while offline: KEEP all evidence photos safe in IndexedDB and pause flush!
        await savePhotoError(item, res.error);
        authExpired = true;
        failed += 1;
        break;
      } else if (res.transient) {
        // Network / Blob / 429 / 5xx hiccup: KEEP photos safe for next retry!
        await savePhotoError(item, res.error);
        failed += 1;
        break;
      } else {
        // Terminal 400 / 403 / 404 / 413 validation rejection: remove poison pill so later photos are not deadlocked.
        await removeOfflinePhoto(item.id);
        failed += 1;
      }
    } catch {
      failed += 1;
      break;
    }
  }
  return { synced, failed, authExpired };
}

/* ---------------------------------------------- unit 08: photos that belong to a queued op */

async function putEntry(entry: OfflinePhotoEntry): Promise<boolean> {
  const db = await openDb();
  if (!db) return false;
  const ok = await new Promise<boolean>((resolve) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).put(entry);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => resolve(false);
    tx.onabort = () => resolve(false);
  });
  db.close();
  return ok;
}

// Stored under the op id so the replay can find it; refused without a signed-in owner (shared phones).
export async function saveOpPhoto(opId: string, file: Blob, fileName: string): Promise<boolean> {
  if (currentPhotoOwner === undefined) return false;
  return putEntry({ id: opId, url: "", fileName, mime: file.type || "image/jpeg", blob: file, queuedAt: new Date().toISOString(), ownerId: currentPhotoOwner, forOp: true });
}

export async function loadOpPhoto(opId: string): Promise<OfflinePhotoEntry | null> {
  if (currentPhotoOwner === undefined) return null;
  const owner = currentPhotoOwner;
  const db = await openDb();
  if (!db) return null;
  const hit = await new Promise<OfflinePhotoEntry | null>((resolve) => {
    const req = db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).get(opId);
    req.onsuccess = () => resolve((req.result as OfflinePhotoEntry | undefined) ?? null);
    req.onerror = () => resolve(null);
  });
  db.close();
  return hit && hit.ownerId === owner && hit.forOp ? hit : null;
}

export const deleteOpPhoto = removeOfflinePhoto;
