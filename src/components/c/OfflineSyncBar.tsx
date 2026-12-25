"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { cAddBoxToMasterBag, cAddToBox, cConfirmHandover, cPickup, cReceiveItem, cReportIncident, cSealBox, cSealMasterBag } from "@/app/actions/c";
import type { ActionResult } from "@/app/actions/result";
import { Icon } from "@/components/icons/Icon";
import { uploadFile } from "@/components/media/upload";
import { Alert, Button } from "@/components/ui";
import {
  OFFLINE_PHOTO_EVENT,
  deleteOpPhoto,
  flushOfflinePhotos,
  listOfflinePhotos,
  loadOpPhoto,
  setOfflinePhotoOwner,
} from "@/lib/c/offlinePhotoStore";
import {
  OFFLINE_QUEUE_ADDED_EVENT,
  describeOp,
  flushOfflineQueue,
  getOfflineQueueServerSnapshot,
  listOfflineQueue,
  removeOfflineScan,
  retryOfflineScan,
  setOfflineQueueOwner,
  subscribeOfflineQueue,
  type OfflineMeta,
  type OfflineScanItem,
} from "@/lib/c/offlineQueue";

// Unit 08: replays one queued op. Its photo (if any) goes up first and the media id is saved on the op, so a
// retry does not upload it again. The server re-checks state and permissions; `retry` answers (session
// expired, server fault) are hard errors that stop the replay, any other refusal is a conflict.
async function replayOp(item: OfflineScanItem, save: (patch: Partial<OfflineMeta>) => void): Promise<{ ok: boolean; error?: string; hard?: boolean }> {
  let mediaId = item.mediaId ?? "";
  if (!mediaId && item.photoUrl) {
    const photo = await loadOpPhoto(item.id);
    if (!photo) return { ok: false, error: "Ảnh của thao tác này không còn trên máy. Chụp lại và làm lại thao tác." };
    const up = await uploadFile(item.photoUrl, new File([photo.blob], photo.fileName, { type: photo.mime }), photo.fileName, () => undefined, item.queuedAt);
    if (!up.ok) return { ok: false, error: up.error, hard: up.transient || up.status === 401 };
    mediaId = up.id;
    save({ mediaId });
    await deleteOpPhoto(item.id);
  }
  const op = item.id, at = item.queuedAt;
  let r: ActionResult<unknown>;
  switch (item.kind) {
    case "handover_receive": {
      const res = await cReceiveItem(item.handoverId, item.code, item.sealNo !== undefined ? { sealNo: item.sealNo, mediaId } : undefined, op, at);
      // Applied, but the goods need a person: keep it in "Cần xử lý" (a retry is ignored by the server).
      if (res.ok && res.data.held) return { ok: false, error: `Đã nhận thùng ${item.code} nhưng số niêm phong không khớp lúc gửi: thùng bị giữ, không mở, để riêng. Chủ hệ thống và đại lý gửi đã được báo.` };
      r = res;
      break;
    }
    case "handover_confirm": r = await cConfirmHandover(item.handoverId, item.allowMissing, undefined, op, at); break;
    case "box_add": r = await cAddToBox(item.boxCode, item.orderOrParcelCode, item.parcels, op, at); break;
    case "bag_add": r = await cAddBoxToMasterBag(item.bagCode, item.boxCode, op, at); break;
    case "box_seal": r = await cSealBox(item.boxCode, item.sealNo, mediaId, op, at); break;
    case "bag_seal": r = await cSealMasterBag(item.bagCode, item.sealNo, mediaId, op, at); break;
    case "pickup": r = await cPickup(item.orderCode, item.pin, item.parcels, op, at); break;
    case "incident": r = await cReportIncident({ subject: item.subject, type: item.incidentType, note: item.note, mediaId }, op, at); break;
  }
  return r.ok ? { ok: true } : { ok: false, error: r.error, hard: r.retry === true };
}

function subscribeOnline(cb: () => void): () => void {
  window.addEventListener("online", cb);
  window.addEventListener("offline", cb);
  return () => {
    window.removeEventListener("online", cb);
    window.removeEventListener("offline", cb);
  };
}

function getOnlineSnapshot(): boolean {
  return typeof navigator === "undefined" ? true : navigator.onLine;
}

function getOnlineServerSnapshot(): boolean {
  return true;
}

async function withCrossTabLock(key: string, fn: () => Promise<void>): Promise<void> {
  if (typeof navigator !== "undefined" && navigator.locks && typeof navigator.locks.request === "function") {
    await navigator.locks.request(key, { ifAvailable: true }, async (lock) => {
      if (!lock) return;
      await fn();
    });
    return;
  }
  await fn();
}

export function OfflineSyncBar({ userId }: { userId: number }) {
  const router = useRouter();
  const online = useSyncExternalStore(subscribeOnline, getOnlineSnapshot, getOnlineServerSnapshot);
  const queue = useSyncExternalStore(
    subscribeOfflineQueue,
    () => {
      // Sync BOTH scan & photo owners synchronously on render snapshot before any click can fire!
      setOfflineQueueOwner(userId);
      setOfflinePhotoOwner(userId);
      return listOfflineQueue();
    },
    getOfflineQueueServerSnapshot,
  );
  const [photoCount, setPhotoCount] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const lockRef = useRef(false);

  const syncNow = useCallback(async () => {
    setOfflineQueueOwner(userId);
    setOfflinePhotoOwner(userId);
    // Acquire in-tab lock synchronously BEFORE the first await (eliminates TOCTOU duplicate uploads!).
    if (lockRef.current || (typeof navigator !== "undefined" && !navigator.onLine)) return;
    lockRef.current = true;
    try {
      await withCrossTabLock(`pf-offline-sync-${userId}`, async () => {
        const pendingScans = listOfflineQueue().filter((x) => !x.conflict).length;
        const pendingPhotos = (await listOfflinePhotos()).length;
        if (pendingScans === 0 && pendingPhotos === 0) return;
        setSyncing(true);
        try {
          const scanRes = pendingScans > 0
            ? await flushOfflineQueue(replayOp)
            : { synced: 0, failed: 0 };

          const photoRes = pendingPhotos > 0
            ? await flushOfflinePhotos(async (url, file, queuedAt) => {
                const r = await uploadFile(url, file, file.name, () => undefined, queuedAt);
                if (r.ok) return { ok: true, id: r.id };
                return { ok: false, error: r.error, status: r.status, transient: r.transient };
              })
            : { synced: 0, failed: 0, authExpired: false };

          const leftPhotos = (await listOfflinePhotos()).length;
          setPhotoCount(leftPhotos);


          const totalSynced = scanRes.synced + photoRes.synced;
          const totalFailed = scanRes.failed + photoRes.failed;
          if (photoRes.authExpired) {
            setSyncNotice("Phiên đăng nhập đã hết hạn. Ảnh offline vẫn được giữ an toàn trên máy — hãy đăng nhập lại để tiếp tục đồng bộ.");
          } else if (totalSynced > 0 || totalFailed > 0) {
            setSyncNotice(
              totalFailed > 0
                ? `Đã gửi ${scanRes.synced} thao tác & ${photoRes.synced} ảnh; ${totalFailed} mục chưa gửi được.`
                : `Đã gửi ${scanRes.synced} thao tác & ${photoRes.synced} ảnh theo đúng thứ tự đã làm.`,
            );
          }
          if (totalSynced > 0) router.refresh();
        } finally {
          setSyncing(false);
        }
      });
    } finally {
      lockRef.current = false;
    }
  }, [router, userId]);

  useEffect(() => {
    let active = true;
    setOfflineQueueOwner(userId);
    setOfflinePhotoOwner(userId);
    const loadCount = () => {
      void listOfflinePhotos().then((list) => {
        if (active) setPhotoCount(list.length);
      });
    };
    loadCount();
    const onBackOnline = () => void syncNow();
    window.addEventListener(OFFLINE_PHOTO_EVENT, loadCount);
    window.addEventListener("online", onBackOnline);
    // An op queued while the phone says "online" (Wi-Fi without internet) is tried at once, then every 30 s.
    window.addEventListener(OFFLINE_QUEUE_ADDED_EVENT, onBackOnline);
    const retry = window.setInterval(() => { if (active && navigator.onLine) void syncNow(); }, 30_000);
    const t = navigator.onLine ? window.setTimeout(() => { if (active) void syncNow(); }, 250) : undefined;
    return () => {
      active = false;
      window.clearTimeout(t);
      window.clearInterval(retry);
      window.removeEventListener(OFFLINE_PHOTO_EVENT, loadCount);
      window.removeEventListener("online", onBackOnline);
      window.removeEventListener(OFFLINE_QUEUE_ADDED_EVENT, onBackOnline);
    };
  }, [userId, syncNow]);

  const pending = queue.filter((x) => !x.conflict);
  const conflicts = queue.filter((x) => x.conflict);
  const totalPending = pending.length + photoCount;
  if (online && totalPending === 0 && conflicts.length === 0 && !syncNotice) {
    return null;
  }

  const lastError = pending.find((x) => x.lastError)?.lastError;
  const earliest = pending[0]?.queuedAt
    ? new Date(pending[0].queuedAt).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" })
    : null;

  return (
    <div className="stack-sm" style={{ marginBottom: "var(--s-4)" }} data-testid="offline-sync-bar">
      {!online || totalPending > 0 || syncNotice ? (
        <Alert tone={!online ? "warning" : lastError ? "danger" : totalPending > 0 ? "info" : "success"}>
          <div className="spread" style={{ flexWrap: "wrap", gap: 10 }}>
            <div className="row" style={{ gap: 8 }}>
              {!online ? <Icon name="wifi-off" size={18} /> : null}
              <span aria-live="polite" data-testid="offline-sync-text">
                {!online
                  ? `Mất mạng — thao tác đã lưu trên máy, sẽ gửi khi có mạng${totalPending ? ` (${pending.length} thao tác${photoCount ? `, ${photoCount} ảnh` : ""} chờ gửi)` : ""}.`
                  : totalPending > 0
                    ? `Còn ${pending.length} thao tác${photoCount ? ` & ${photoCount} ảnh` : ""} chờ gửi${earliest ? ` (từ ${earliest})` : ""}.`
                    : syncNotice}
                {lastError ? ` Lỗi gần nhất: ${lastError}` : ""}
              </span>
            </div>
            {online && totalPending > 0 ? (
              <Button size="sm" icon="refresh" loading={syncing} onClick={() => void syncNow()}>
                Đồng bộ ngay ({totalPending})
              </Button>
            ) : syncNotice && totalPending === 0 ? (
              <Button size="sm" variant="ghost" icon="x" onClick={() => setSyncNotice(null)}>
                Ẩn
              </Button>
            ) : null}
          </div>
        </Alert>
      ) : null}
      {conflicts.length ? (
        <Alert tone="danger" title={`Cần xử lý (${conflicts.length})`}>
          <ul className="plain-list small stack-sm" data-testid="offline-conflicts">
            {conflicts.map((c) => (
              <li key={c.id} className="spread" style={{ gap: 8, flexWrap: "wrap" }}>
                <span><strong>{describeOp(c)}</strong>: {c.lastError}</span>
                <span className="row" style={{ gap: 6 }}>
                  <Button size="sm" variant="outline" icon="refresh" onClick={() => { retryOfflineScan(c.id); void syncNow(); }}>Thử lại</Button>
                  <Button size="sm" variant="ghost" icon="trash" onClick={() => { removeOfflineScan(c.id); void deleteOpPhoto(c.id); }}>Bỏ qua</Button>
                </span>
              </li>
            ))}
          </ul>
        </Alert>
      ) : null}
    </div>
  );
}
