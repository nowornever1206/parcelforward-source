"use client";

import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/icons/Icon";
import { Alert, Button, Select } from "@/components/ui";
import { canStamp, createStampedStream, type StampInfo } from "./stamp";
import { resizePhoto } from "./resize";
import { parseVideoQuality, qualityPreset, recorderOptions, videoCapBytes } from "./quality";
import { pickVideoType, uploadFile, uploadMedia, videoFileName } from "./upload";
import { useCameras } from "./useCameras";

// Length of a video file in seconds, or null when the browser cannot tell.
function videoSeconds(f: File): Promise<number | null> {
  return new Promise((resolve) => {
    const v = document.createElement("video");
    const url = URL.createObjectURL(f);
    const done = (x: number | null) => { URL.revokeObjectURL(url); resolve(x); };
    const t = window.setTimeout(() => done(null), 4000);
    v.preload = "metadata";
    v.onloadedmetadata = () => { window.clearTimeout(t); done(Number.isFinite(v.duration) ? v.duration : null); };
    v.onerror = () => { window.clearTimeout(t); done(null); };
    v.src = url;
  });
}

type Upload = { id: number; name: string; blob: Blob; progress: number; status: "uploading" | "done" | "error"; error?: string };

const canRecord = () => typeof window !== "undefined" && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== "undefined";

// Records video straight from the phone, tablet or USB camera and attaches it to the order (original
// requirement: "quay video trực tiếp trên app"). Videos carry a burned-in stamp (order code, time,
// staff). Photos come from the camera or the gallery. Every file uploads with progress and retry.
export function MediaCapture({
  orderCode,
  step,
  maxVideoSeconds,
  stamp,
  photos = true,
  video = true,
  uploadUrl,
  onUploaded,
}: {
  orderCode: string;
  step: "receive" | "inspect" | "pack" | "other";
  maxVideoSeconds: number;
  stamp?: StampInfo;
  photos?: boolean;
  video?: boolean;
  /** Upload somewhere else than the order media endpoint (consolidation boxes). */
  uploadUrl?: string;
  onUploaded: () => void;
}) {
  const { cameras, cameraId, setCameraId, quality, setQuality, open } = useCameras();
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [recording, setRecording] = useState<"off" | "preview" | "recording" | "review">("off");
  const [seconds, setSeconds] = useState(0);
  const [camError, setCamError] = useState<string | null>(null);
  const [recorded, setRecorded] = useState<Blob | null>(null);
  const [supportsRecording, setSupportsRecording] = useState(false);
  const nextId = useRef(1);
  const videoEl = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const stamped = useRef<{ stop(): void } | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const timer = useRef<number | null>(null);
  const reviewUrl = useRef<string | null>(null);
  const alive = useRef(true);
  const photoInput = useRef<HTMLInputElement>(null);
  const videoInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- browser capability is only known after mounting
    setSupportsRecording(canRecord());
    alive.current = true;
    return () => {
      alive.current = false;
      stopCamera();
      freeReview();
    };
  }, []);

  // The recorded take shown for review holds the whole video in memory until its URL is revoked.
  function freeReview() {
    if (reviewUrl.current) URL.revokeObjectURL(reviewUrl.current);
    reviewUrl.current = null;
  }

  function stopCamera() {
    if (timer.current) window.clearInterval(timer.current);
    stamped.current?.stop();
    stamped.current = null;
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
  }

  async function send(entry: Upload) {
    const progress = (p: number) => setUploads((list) => list.map((u) => (u.id === entry.id ? { ...u, progress: p } : u)));
    const res = uploadUrl ? await uploadFile(uploadUrl, entry.blob, entry.name, progress) : await uploadMedia(orderCode, step, entry.blob, entry.name, progress);
    // Once sent, keep only the type of the file (for its icon), not the bytes: a packing station records many videos.
    setUploads((list) => list.map((u) => (u.id === entry.id
      ? { ...u, status: res.ok ? "done" : "error", error: res.ok ? undefined : res.error, blob: res.ok ? new Blob([], { type: u.blob.type }) : u.blob }
      : u)));
    if (res.ok) onUploaded();
  }

  function enqueue(blob: Blob, name: string) {
    const entry: Upload = { id: nextId.current++, name, blob, progress: 0, status: "uploading" };
    setUploads((list) => [...list, entry]);
    void send(entry);
  }

  // A video from the phone's gallery is sent only if it is no bigger than the longest in-app recording could be
  // (a phone's own 1080p clip is ~10x bigger per second and has no stamp). Otherwise: record it in the app.
  async function pickGalleryVideo(f: File) {
    const seconds = await videoSeconds(f);
    // Known length: compare with what an in-app recording of the same length would weigh; else the longest one.
    const cap = videoCapBytes(seconds && seconds > 0 ? Math.min(seconds, maxVideoSeconds) : maxVideoSeconds);
    if (f.size > cap || (seconds !== null && seconds > maxVideoSeconds + 1)) {
      const why = seconds !== null && seconds > maxVideoSeconds + 1 ? `dài ${Math.round(seconds)} giây, tối đa ${maxVideoSeconds} giây` : `nặng ${(f.size / 1048576).toFixed(0)} MB, quay trong app chỉ cỡ ${Math.max(1, Math.floor(cap / 1048576))} MB`;
      setCamError(`Không gửi video "${f.name}": ${why}. Hãy bấm "Quay video" để quay trong app: video nhẹ hơn nhiều và có đóng dấu mã đơn, giờ.`);
      return;
    }
    setCamError(null);
    enqueue(f, f.name);
  }

  function retry(entry: Upload) {
    setUploads((list) => list.map((u) => (u.id === entry.id ? { ...u, status: "uploading", progress: 0, error: undefined } : u)));
    void send(entry);
  }

  async function openCamera() {
    setCamError(null);
    try {
      const s = await open(qualityPreset(quality).audio);
      // The page was left, or the button pressed twice, while the camera was starting: release this one.
      if (!alive.current || stream.current) {
        s.getTracks().forEach((t) => t.stop());
        return;
      }
      stream.current = s;
      setRecording("preview");
      requestAnimationFrame(() => {
        if (videoEl.current) {
          videoEl.current.srcObject = s;
          videoEl.current.muted = true;
          void videoEl.current.play();
        }
      });
    } catch {
      setCamError("Không mở được camera. Hãy cho phép trình duyệt dùng camera, hoặc chọn video đã quay sẵn.");
    }
  }

  function startRecording() {
    if (!stream.current || !videoEl.current) return;
    const preset = qualityPreset(quality);
    let source = stream.current;
    if ((stamp || preset.smartClamp) && canStamp()) {
      const s = createStampedStream(stream.current, videoEl.current, stamp, quality);
      stamped.current = s;
      source = s.stream;
    }
    const type = pickVideoType(preset.audio);
    const rec = new MediaRecorder(source, recorderOptions(quality, type));
    chunks.current = [];
    rec.ondataavailable = (e) => { if (e.data.size > 0) chunks.current.push(e.data); };
    rec.onstop = () => {
      const blob = new Blob(chunks.current, { type: (rec.mimeType || type || "video/webm").split(";")[0] });
      setRecorded(blob);
      setRecording("review");
      stopCamera();
      if (videoEl.current) {
        videoEl.current.srcObject = null;
        freeReview();
        reviewUrl.current = URL.createObjectURL(blob);
        videoEl.current.src = reviewUrl.current;
        videoEl.current.muted = false;
      }
    };
    recorder.current = rec;
    rec.start(1000);
    setSeconds(0);
    setRecording("recording");
    timer.current = window.setInterval(() => {
      setSeconds((s) => {
        if (s + 1 >= maxVideoSeconds && rec.state === "recording") rec.stop();
        return s + 1;
      });
    }, 1000);
  }

  function stopRecording() {
    if (timer.current) window.clearInterval(timer.current);
    if (recorder.current?.state === "recording") recorder.current.stop();
  }

  function useRecorded() {
    if (!recorded) return;
    enqueue(recorded, videoFileName(orderCode, recorded));
    closeRecorder();
  }

  function closeRecorder() {
    stopCamera();
    freeReview();
    setRecorded(null);
    setRecording("off");
    setSeconds(0);
  }

  const mmss = (s: number) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;

  return (
    <div className="stack-sm">
      {camError ? <Alert tone="warning">{camError}</Alert> : null}

      {recording === "off" ? (
        <div className="row-wrap">
          {video && supportsRecording ? <Button size="lg" icon="video" onClick={openCamera}>Quay video</Button> : null}
          {photos ? <Button size="lg" variant="secondary" icon="camera" onClick={() => photoInput.current?.click()}>Chụp / chọn ảnh</Button> : null}
          {video ? <Button size="lg" variant="outline" icon="upload" onClick={() => videoInput.current?.click()}>Chọn video có sẵn</Button> : null}
{video && supportsRecording ? (
            <Select label="Chất lượng video" value={quality} onChange={(e) => setQuality(parseVideoQuality(e.target.value))}>
              <option value="smart">Siêu nén kho (480p · Δ=0 + VFR · tắt mic)</option>
              <option value="480p">480p (15fps · tắt mic)</option>
              <option value="720p">720p (nét cao + mic)</option>
            </Select>
          ) : null}
          {video && supportsRecording && cameras.length > 1 ? (
            <Select label="Camera" value={cameraId} onChange={(e) => setCameraId(e.target.value)}>
              <option value="">Mặc định (camera sau)</option>
              {cameras.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
            </Select>
          ) : null}
        </div>
      ) : (
        <div className="recorder">
          <video ref={videoEl} className="recorder-video" playsInline muted={recording !== "review"} controls={recording === "review"} />
          <div className="recorder-bar">
            {recording === "recording" ? <span className="rec-dot" aria-hidden="true" /> : null}
            <span className="num strong" aria-live="polite">
              {mmss(seconds)} / {mmss(maxVideoSeconds)}
              {recording === "review" && recorded ? ` · ${recorded.size < 1024 * 1024 ? `${Math.round(recorded.size / 1024)} KB` : `${(recorded.size / (1024 * 1024)).toFixed(2)} MB`}` : ""}
            </span>
            {stamp && recording !== "review" ? <span className="tiny muted">Đóng dấu mã đơn · giờ · nhân viên</span> : null}
            <span className="grow" />
            {recording === "preview" ? <Button size="lg" icon="video" onClick={startRecording}>Bắt đầu quay</Button> : null}
            {recording === "recording" ? <Button size="lg" variant="danger" icon="x" onClick={stopRecording}>Dừng</Button> : null}
            {recording === "review" ? (
              <>
                <Button size="lg" variant="outline" icon="refresh" onClick={() => { closeRecorder(); void openCamera(); }}>Quay lại</Button>
                <Button size="lg" icon="check" onClick={useRecorded}>Dùng video này</Button>
              </>
            ) : null}
            {recording !== "review" ? <Button size="lg" variant="ghost" icon="x" onClick={closeRecorder}>Đóng</Button> : null}
          </div>
        </div>
      )}

      <input ref={photoInput} type="file" accept="image/*" capture="environment" multiple hidden onChange={(e) => { Array.from(e.target.files ?? []).forEach((f) => void resizePhoto(f).then((r) => enqueue(r, r.name))); e.target.value = ""; }} />
      <input ref={videoInput} type="file" accept="video/*" hidden onChange={(e) => { Array.from(e.target.files ?? []).forEach((f) => void pickGalleryVideo(f)); e.target.value = ""; }} />

      {uploads.length > 0 ? <UploadList uploads={uploads} onRetry={retry} /> : null}
    </div>
  );
}

export function UploadList({ uploads, onRetry }: { uploads: { id: number; name: string; blob: Blob; progress: number; status: "uploading" | "done" | "error"; error?: string }[]; onRetry: (u: Upload) => void }) {
  return (
    <ul className="file-list" aria-label="Tệp đang tải">
      {uploads.map((u) => (
        <li key={u.id} className="file-item">
          <span className="file-thumb"><Icon name={u.blob.type.startsWith("video") ? "video" : "image"} size={18} /></span>
          <div style={{ minWidth: 0 }}>
            <div className="small strong" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{u.name}</div>
            <div className={`progress ${u.status === "done" ? "is-done" : ""}`} role="progressbar" aria-valuenow={u.progress} aria-valuemin={0} aria-valuemax={100} aria-label={u.name}>
              <span style={{ width: `${u.progress}%` }} />
            </div>
            {u.error ? <div className="tiny" style={{ color: "var(--c-danger-text)" }}>{u.error}</div> : null}
          </div>
          {u.status === "error" ? (
            <Button size="sm" variant="outline" icon="refresh" onClick={() => onRetry(u)}>Thử lại</Button>
          ) : (
            <span className="tiny muted num">{u.status === "done" ? "Xong" : `${u.progress}%`}</span>
          )}
        </li>
      ))}
    </ul>
  );
}
