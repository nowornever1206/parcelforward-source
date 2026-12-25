"use client";

import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/icons/Icon";

type Entry = { id: number; name: string; size: number; kind: "image" | "video" | "other"; progress: number; failed?: boolean };

function kindOf(type: string): Entry["kind"] {
  if (type.startsWith("image/")) return "image";
  if (type.startsWith("video/")) return "video";
  return "other";
}

function sizeText(bytes: number): string {
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

// UI-only upload area: it shows files and a simulated progress bar. Nothing is sent anywhere;
// the real upload (direct to private storage with a signed URL) is built with the back end.
export type UploadSummary = { photos: number; videos: number; pending: number };

export function UploadArea({
  title,
  hint,
  accept = "image/*,video/*",
  capture,
  onChange,
}: {
  title: string;
  hint: string;
  accept?: string;
  capture?: "environment" | "user";
  /** Receives how many photos and videos were added and how many are still uploading. Pass a stable function. */
  onChange?: (summary: UploadSummary) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [files, setFiles] = useState<Entry[]>([]);
  const nextId = useRef(1);

  useEffect(() => {
    onChange?.({
      photos: files.filter((f) => f.kind === "image").length,
      videos: files.filter((f) => f.kind === "video").length,
      pending: files.filter((f) => f.progress < 100).length,
    });
  }, [files, onChange]);

  function add(list: FileList | null) {
    if (!list || list.length === 0) return;
    const added: Entry[] = Array.from(list).map((f) => ({
      id: nextId.current++,
      name: f.name,
      size: f.size,
      kind: kindOf(f.type),
      progress: 0,
    }));
    setFiles((prev) => [...prev, ...added]);
    added.forEach((entry) => {
      let p = 0;
      const timer = window.setInterval(() => {
        p = Math.min(100, p + 20 + Math.round(Math.random() * 20));
        setFiles((prev) => prev.map((e) => (e.id === entry.id ? { ...e, progress: p } : e)));
        if (p >= 100) window.clearInterval(timer);
      }, 280);
    });
  }

  return (
    <div className="stack-sm">
      <div
        className={`dropzone ${over ? "is-over" : ""}`}
        role="button"
        tabIndex={0}
        onClick={() => input.current?.click()}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            input.current?.click();
          }
        }}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          add(e.dataTransfer.files);
        }}
      >
        <span className="dz-icon"><Icon name="upload" size={30} /></span>
        <strong>{title}</strong>
        <span className="small">{hint}</span>
        <input
          ref={input}
          type="file"
          multiple
          accept={accept}
          capture={capture}
          hidden
          onChange={(e) => {
            add(e.target.files);
            e.target.value = "";
          }}
        />
      </div>
      {files.length > 0 ? (
        <ul className="file-list" aria-label="Tệp đã chọn">
          {files.map((f) => (
            <li key={f.id} className="file-item">
              <span className="file-thumb"><Icon name={f.kind === "video" ? "video" : f.kind === "image" ? "image" : "file"} size={18} /></span>
              <div style={{ minWidth: 0 }}>
                <div className="small strong" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{f.name}</div>
                <div className={`progress ${f.progress >= 100 ? "is-done" : ""}`} role="progressbar" aria-valuenow={f.progress} aria-valuemin={0} aria-valuemax={100} aria-label={f.name}>
                  <span style={{ width: `${f.progress}%` }} />
                </div>
              </div>
              <span className="tiny muted num">{f.progress >= 100 ? "Xong" : `${f.progress}%`} · {sizeText(f.size)}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
