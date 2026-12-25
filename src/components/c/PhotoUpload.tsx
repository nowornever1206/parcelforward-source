"use client";

import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/icons/Icon";
import { Button } from "@/components/ui";
import { resizePhoto } from "@/components/media/resize";
import { uploadFile } from "@/components/media/upload";
import { OFFLINE_PHOTO_SYNCED_EVENT, enqueueOfflinePhoto } from "@/lib/c/offlinePhotoStore";

// Take (or pick) one photo and upload it; reports the stored id. Used for seals, incidents,
// deliveries and the customer's declaration photos.
// For authenticated staff/partner screens (non-token URLs), buffers resized photos in IndexedDB when offline
// and automatically binds the synced mediaId when OfflineSyncBar flushes them back online.
// onOffline (unit 08): the form queues the photo together with its op instead; the photo is handed back
// when it cannot be uploaded now.
export function PhotoUpload({ url, label, onUploaded, onOffline, testId }: { url: string; label: string; onUploaded: (id: string) => void; onOffline?: (file: File) => void; testId?: string }) {
  const input = useRef<HTMLInputElement>(null);
  const onUploadedRef = useRef(onUploaded);
  useEffect(() => {
    onUploadedRef.current = onUploaded;
  }, [onUploaded]);

  const [state, setState] = useState<{ status: "idle" | "uploading" | "done" | "queued" | "held" | "error"; progress: number; name?: string; error?: string }>({ status: "idle", progress: 0 });
  const canOfflineQueue = !url.includes("token=");

  useEffect(() => {
    if (!canOfflineQueue) return;
    const handler = (ev: Event) => {
      const detail = (ev as CustomEvent<{ url: string; id: string }>).detail;
      if (detail && detail.url === url && detail.id) {
        setState((s) => (s.status === "queued" ? { status: "done", progress: 100, name: s.name } : s));
        onUploadedRef.current(detail.id);
      }
    };
    window.addEventListener(OFFLINE_PHOTO_SYNCED_EVENT, handler);
    return () => window.removeEventListener(OFFLINE_PHOTO_SYNCED_EVENT, handler);
  }, [url, canOfflineQueue]);

  async function pick(original: File) {
    setState({ status: "uploading", progress: 0, name: original.name });
    const capturedAt = new Date().toISOString();
    const file = await resizePhoto(original);
    const holdForOp = () => {
      onOffline?.(file);
      setState({ status: "held", progress: 0, name: file.name });
    };
    if (onOffline && typeof navigator !== "undefined" && !navigator.onLine) return holdForOp();
    if (canOfflineQueue && typeof navigator !== "undefined" && !navigator.onLine) {
      const saved = await enqueueOfflinePhoto(url, file, file.name);
      if (saved) {
        setState({ status: "queued", progress: 0, name: file.name });
        return;
      }
      setState({ status: "error", progress: 0, name: file.name, error: "Bộ nhớ đệm thiết bị đầy hoặc không khả dụng. Hãy kết nối mạng rồi chụp lại." });
      return;
    }
    const res = await uploadFile(url, file, file.name, (p) => setState((s) => ({ ...s, progress: p })), capturedAt);
    if (res.ok) {
      setState({ status: "done", progress: 100, name: file.name });
      onUploaded(res.id);
    } else if (onOffline && res.transient && res.status !== 401) {
      holdForOp();
    } else if (canOfflineQueue && res.transient && res.status !== 401) {
      const saved = await enqueueOfflinePhoto(url, file, file.name);
      if (saved) {
        setState({ status: "queued", progress: 0, name: file.name });
        return;
      }
      setState({ status: "error", progress: 0, name: file.name, error: res.error });
    } else {
      setState({ status: "error", progress: 0, name: file.name, error: res.error });
    }
  }

  return (
    <div className="stack-sm">
      <div className="row-wrap">
        <Button type="button" variant={state.status === "done" ? "outline" : "secondary"} icon="camera" onClick={() => input.current?.click()} loading={state.status === "uploading"}>
          {state.status === "done" ? `Chụp lại: ${label}` : label}
        </Button>
        {state.status === "done" ? <span className="small" style={{ color: "var(--c-success)" }}><Icon name="check" size={14} /> Đã tải ảnh</span> : null}
        {state.status === "queued" ? <span className="small" style={{ color: "var(--c-warning-text)" }}>⏱ Mất mạng: đã lưu tạm ảnh vào máy (IndexedDB), sẽ tự tải lên và gắn mã ảnh khi có sóng</span> : null}
        {state.status === "held" ? <span className="small" style={{ color: "var(--c-warning-text)" }} data-testid="photo-held">⏱ Mất mạng: ảnh giữ trên máy, sẽ gửi cùng thao tác khi có mạng</span> : null}
        {state.status === "uploading" ? <span className="small muted">{state.progress}%</span> : null}
      </div>
      {state.error ? <span className="small" style={{ color: "var(--c-danger-text)" }}>{state.error}</span> : null}
      <input
        ref={input}
        data-testid={testId}
        type="file"
        accept="image/*"
        capture="environment"
        hidden
        onChange={(e) => { const f = e.target.files?.[0]; if (f) void pick(f); e.target.value = ""; }}
      />
    </div>
  );
}
