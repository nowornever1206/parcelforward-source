"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { findOrderAction } from "@/app/actions/warehouse";
import { Icon } from "@/components/icons/Icon";
import { createQrReader } from "@/components/media/qr";
import { useCameras } from "@/components/media/useCameras";
import { Alert, Button, ButtonLink, Input, Select } from "@/components/ui";

// Scans the order QR with the device camera and opens the order. Typing the code always works.
export function ScanView() {
  const router = useRouter();
  const { cameras, cameraId, setCameraId, open: openCam } = useCameras();
  const [code, setCode] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [camera, setCamera] = useState<"off" | "starting" | "on">("off");
  const [camErr, setCamErr] = useState<string | null>(null);
  const videoEl = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const loop = useRef<number | null>(null);
  const busy = useRef(false);

  useEffect(() => () => stop(), []);

  function stop() {
    if (loop.current) window.clearInterval(loop.current);
    loop.current = null;
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
  }

  async function open(raw: string) {
    if (busy.current) return;
    busy.current = true;
    setErr(null);
    const res = await findOrderAction(raw);
    if (res.ok) {
      stop();
      router.push(`/wh/orders/${res.data.code}`);
      return;
    }
    setErr(res.error);
    busy.current = false;
  }

  async function start() {
    setCamErr(null);
    setCamera("starting");
    try {
      const s = await openCam(false);
      stream.current = s;
      setCamera("on");
      const v = videoEl.current!;
      v.srcObject = s;
      await v.play();
      const read = createQrReader();
      loop.current = window.setInterval(async () => {
        if (busy.current) return;
        const text = await read(v);
        if (text) {
          setCode(text);
          void open(text);
        }
      }, 300);
    } catch {
      stop();
      setCamera("off");
      setCamErr("Không mở được camera. Hãy cho phép trình duyệt dùng camera (cần HTTPS), hoặc nhập mã thủ công bên dưới.");
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (code.trim()) void open(code);
  }

  return (
    <div className="stack-lg narrow">
      <div className="page-head" style={{ marginBottom: 0 }}>
        <div>
          <h1>Quét mã QR</h1>
          <p>Đưa mã QR trên kiện vào khung để mở đơn.</p>
        </div>
        <ButtonLink href="/wh/pack" variant="outline" icon="video">Bàn đóng gói</ButtonLink>
      </div>

      {camErr ? <Alert tone="warning">{camErr}</Alert> : null}

      <div className="scan-frame" aria-label="Khung quét camera">
        <video ref={videoEl} className="scan-video" playsInline muted hidden={camera === "off"} />
        <span className="corner tl" /><span className="corner tr" /><span className="corner bl" /><span className="corner br" />
        {camera === "on" ? <div className="scan-line" /> : null}
        {camera !== "on" ? (
          <div className="scan-hint">
            <Icon name="camera" size={28} />
            <Button size="lg" icon="scan" loading={camera === "starting"} onClick={start}>Bật camera để quét</Button>
          </div>
        ) : null}
      </div>
      <div className="row-wrap">
        {camera === "on" ? <Button variant="ghost" onClick={() => { stop(); setCamera("off"); }}>Tắt camera</Button> : null}
        {cameras.length > 1 && camera === "off" ? (
          <Select label="Camera" value={cameraId} onChange={(e) => setCameraId(e.target.value)}>
            <option value="">Mặc định (camera sau)</option>
            {cameras.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          </Select>
        ) : null}
      </div>

      <form onSubmit={submit} className="card card-pad stack">
        <h2>Nhập mã thủ công</h2>
        {err ? <Alert tone="danger">{err}</Alert> : null}
        <Input label="Mã đơn" value={code} onChange={(e) => { setCode(e.target.value); setErr(null); }} autoCapitalize="characters" spellCheck={false} large />
        <Button type="submit" size="lg" iconRight="arrow-right">Mở đơn</Button>
      </form>
    </div>
  );
}
