"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { packTargetAction } from "@/app/actions/warehouse";
import { Icon } from "@/components/icons/Icon";
import { UploadList } from "@/components/media/MediaCapture";
import { createQrReader } from "@/components/media/qr";
import { canStamp, createStampedStream, stampLines } from "@/components/media/stamp";
import { parseVideoQuality, recorderOptions } from "@/components/media/quality";
import { pickVideoType, uploadMedia, videoFileName } from "@/components/media/upload";
import { useCameras } from "@/components/media/useCameras";
import { Alert, Button, Select } from "@/components/ui";
import { STAGE_VI, type Stage } from "@/lib/lifecycle";

type Target = { code: string; stage: string; senderName: string; countryVi: string; packVideos: number };
type Upload = { id: number; name: string; blob: Blob; progress: number; status: "uploading" | "done" | "error"; error?: string; code: string };

// The same QR stays in front of the camera after a recording ends; it may start a new recording
// only after it has been out of view this long.
const SAME_CODE_COOLDOWN_MS = 2500;

// Packing station (idea from PackingProof): the camera stays on at the packing table. Scanning an
// order QR starts a stamped recording for that order; "Dừng & lưu" (or scanning the next order)
// stops it and uploads it as the order's packing video in the background.
export function PackStation({ staffName, maxVideoSeconds }: { staffName: string; maxVideoSeconds: number }) {
  const { cameras, cameraId, setCameraId, quality, setQuality, open } = useCameras();
  const [camera, setCamera] = useState<"off" | "starting" | "on">("off");
  const [camErr, setCamErr] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: "danger" | "info"; text: string } | null>(null);
  const [current, setCurrent] = useState<Target | null>(null);
  const [seconds, setSeconds] = useState(0);
  const [now, setNow] = useState(() => new Date());
  const [uploads, setUploads] = useState<Upload[]>([]);

  const videoEl = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const scanLoop = useRef<number | null>(null);
  const tick = useRef<number | null>(null);
  const rec = useRef<{ recorder: MediaRecorder; chunks: Blob[]; stamped: { stop(): void } | null; target: Target } | null>(null);
  const lastCode = useRef<{ code: string; seenAt: number } | null>(null);
  const busy = useRef(false);
  const nextId = useRef(1);

  useEffect(() => () => shutdown(), []);

  function shutdown() {
    if (scanLoop.current) window.clearInterval(scanLoop.current);
    if (tick.current) window.clearInterval(tick.current);
    scanLoop.current = null;
    tick.current = null;
    if (rec.current?.recorder.state === "recording") rec.current.recorder.stop();
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
  }

  async function send(u: Upload) {
    const res = await uploadMedia(u.code, "pack", u.blob, u.name, (p) => setUploads((l) => l.map((x) => (x.id === u.id ? { ...x, progress: p } : x))));
    setUploads((l) => l.map((x) => (x.id === u.id ? { ...x, status: res.ok ? "done" : "error", error: res.ok ? undefined : res.error } : x)));
  }

  // Stops the current recording; with save=true the video is uploaded to its order.
  function finish(save: boolean): Promise<void> {
    const r = rec.current;
    if (!r) return Promise.resolve();
    rec.current = null;
    if (tick.current) window.clearInterval(tick.current);
    tick.current = null;
    setCurrent(null);
    lastCode.current = { code: r.target.code, seenAt: Date.now() };
    return new Promise((resolve) => {
      r.recorder.onstop = () => {
        r.stamped?.stop();
        if (save && r.chunks.length) {
          const blob = new Blob(r.chunks, { type: (r.recorder.mimeType || "video/webm").split(";")[0] });
          const u: Upload = { id: nextId.current++, name: videoFileName(r.target.code, blob), blob, progress: 0, status: "uploading", code: r.target.code };
          setUploads((l) => [u, ...l]);
          void send(u);
        }
        resolve();
      };
      if (r.recorder.state === "recording") r.recorder.stop();
      else r.recorder.onstop?.(new Event("stop"));
    });
  }

  function begin(target: Target) {
    const s = stream.current;
    const v = videoEl.current;
    if (!s || !v) return;
    let source = s;
    let stamped: { stop(): void } | null = null;
    if (canStamp()) {
      const st = createStampedStream(s, v, { orderCode: target.code, staffName });
      stamped = st;
      source = st.stream;
    }
    const type = pickVideoType();
    const recorder = new MediaRecorder(source, recorderOptions(quality, type));
    const chunks: Blob[] = [];
    recorder.ondataavailable = (e) => { if (e.data.size > 0) chunks.push(e.data); };
    recorder.start(1000);
    rec.current = { recorder, chunks, stamped, target };
    setCurrent(target);
    setSeconds(0);
    tick.current = window.setInterval(() => {
      setNow(new Date());
      setSeconds((x) => {
        if (x + 1 >= maxVideoSeconds) void finish(true);
        return x + 1;
      });
    }, 1000);
  }

  async function onScan(raw: string) {
    const code = raw.trim().toUpperCase();
    const t = Date.now();
    if (rec.current?.target.code === code) return;
    const last = lastCode.current;
    if (last && last.code === code && t - last.seenAt < SAME_CODE_COOLDOWN_MS) {
      last.seenAt = t; // still in view: keep waiting until it leaves the camera
      return;
    }
    if (busy.current) return;
    busy.current = true;
    const res = await packTargetAction(code);
    busy.current = false;
    if (!res.ok) {
      lastCode.current = { code, seenAt: Date.now() };
      setMessage({ tone: "danger", text: res.error });
      return;
    }
    setMessage(null);
    await finish(true); // scanning the next order closes the previous recording
    begin(res.data);
  }

  async function start() {
    setCamErr(null);
    setCamera("starting");
    try {
      const s = await open(true);
      stream.current = s;
      setCamera("on");
      const v = videoEl.current!;
      v.srcObject = s;
      v.muted = true;
      await v.play();
      const read = createQrReader();
      scanLoop.current = window.setInterval(async () => {
        const text = await read(v);
        if (text) void onScan(text);
      }, 400);
    } catch {
      shutdown();
      setCamera("off");
      setCamErr("Không mở được camera. Hãy cho phép trình duyệt dùng camera và micro (cần HTTPS).");
    }
  }

  const mmss = (s: number) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  const stageVi = (s: string) => STAGE_VI[s as Stage] ?? s;

  return (
    <div className="stack-lg">
      <div className="page-head" style={{ marginBottom: 0 }}>
        <div>
          <h1>Bàn đóng gói</h1>
          <p>Bật camera, đưa mã QR của đơn vào khung để tự quay. Quét đơn tiếp theo hoặc bấm &quot;Dừng &amp; lưu&quot; để kết thúc.</p>
        </div>
      </div>

      {camErr ? <Alert tone="warning">{camErr}</Alert> : null}
      {message ? <Alert tone={message.tone}>{message.text}</Alert> : null}

      <div className="pack-grid">
        <div className="stack-sm">
          <div className={`scan-frame pack-frame ${current ? "is-recording" : ""}`} aria-label="Camera bàn đóng gói">
            <video ref={videoEl} className="scan-video" playsInline muted hidden={camera === "off"} />
            {camera !== "on" ? (
              <div className="scan-hint">
                <Icon name="video" size={28} />
                <Button size="lg" icon="camera" loading={camera === "starting"} onClick={start}>Bật camera bàn đóng gói</Button>
              </div>
            ) : null}
            {camera === "on" && !current ? <div className="pack-badge">Chờ quét mã QR đơn…</div> : null}
            {current ? (
              <div className="pack-badge is-rec" data-testid="pack-recording">
                <span className="rec-dot" aria-hidden="true" /> Đang quay đơn <strong className="mono">{current.code}</strong> · <span className="num">{mmss(seconds)}</span>
              </div>
            ) : null}
          </div>
          {camera === "off" ? (
            <Select label="Chất lượng video" value={quality} onChange={(e) => setQuality(parseVideoQuality(e.target.value))}>
              <option value="720p">720p (mặc định)</option>
              <option value="480p">480p (mạng yếu)</option>
            </Select>
          ) : null}
          {camera === "off" && cameras.length > 1 ? (
            <Select label="Camera" value={cameraId} onChange={(e) => setCameraId(e.target.value)}>
              <option value="">Mặc định (camera sau)</option>
              {cameras.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
            </Select>
          ) : null}
          {camera === "on" && !current ? <Button variant="ghost" onClick={() => { shutdown(); setCamera("off"); }}>Tắt camera</Button> : null}
        </div>

        <div className="stack">
          {current ? (
            <div className="card card-pad stack-sm">
              <div className="small muted">Đơn đang quay</div>
              <Link href={`/wh/orders/${current.code}`} className="mono strong" style={{ fontSize: 22 }}>{current.code}</Link>
              <div className="small">{current.senderName} · {current.countryVi} · {stageVi(current.stage)}</div>
              {current.stage !== "inspecting" ? <Alert tone="info">Đơn đang ở bước &quot;{stageVi(current.stage)}&quot;. Video vẫn được lưu vào đơn.</Alert> : null}
              <div className="tiny muted">Đóng dấu trên video:</div>
              <pre className="stamp-preview" data-testid="stamp-preview">{stampLines({ orderCode: current.code, staffName }, now).join("\n")}</pre>
              <div className="row-wrap">
                <Button size="lg" icon="check" onClick={() => void finish(true)}>Dừng &amp; lưu</Button>
                <Button size="lg" variant="ghost" onClick={() => void finish(false)}>Hủy, không lưu</Button>
              </div>
            </div>
          ) : (
            <div className="card card-pad small muted">Chưa quay đơn nào. Mỗi video được đóng dấu mã đơn, giờ và tên nhân viên ({staffName}).</div>
          )}
          {uploads.length > 0 ? (
            <div className="card card-pad stack-sm">
              <h2 className="small strong">Video đã quay</h2>
              <UploadList uploads={uploads} onRetry={(u) => { setUploads((l) => l.map((x) => (x.id === u.id ? { ...x, status: "uploading", progress: 0, error: undefined } : x))); void send(u as Upload); }} />
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
