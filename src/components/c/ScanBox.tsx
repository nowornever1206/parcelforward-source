"use client";

import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Icon } from "@/components/icons/Icon";
import { createQrReader } from "@/components/media/qr";
import { useCameras } from "@/components/media/useCameras";
import { Button } from "@/components/ui";
import { useHydrated } from "@/components/useHydrated";

// One scan input for every screen: type, use a handheld/Bluetooth scanner (it types + Enter), or scan
// continuously with the camera. The same code is ignored for 2 seconds so one QR is not read twice.
export function ScanBox({ label, placeholder, onScan, busy, autoFocus }: { label: string; placeholder?: string; onScan: (code: string) => void; busy?: boolean; autoFocus?: boolean }) {
  const [value, setValue] = useState("");
  const [camera, setCamera] = useState(false);
  const [camErr, setCamErr] = useState<string | null>(null);
  const { open } = useCameras();
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const loop = useRef<number | null>(null);
  const last = useRef<{ code: string; at: number } | null>(null);
  const handler = useRef(onScan);
  const alive = useRef(true);
  useEffect(() => { handler.current = onScan; }, [onScan]);

  function stop() {
    if (loop.current) window.clearInterval(loop.current);
    loop.current = null;
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
  }
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; stop(); };
  }, []);

  async function startCamera() {
    setCamErr(null);
    try {
      const s = await open(false);
      // Left the page, or pressed twice, while the camera was starting: release this one.
      if (!alive.current || stream.current) {
        s.getTracks().forEach((t) => t.stop());
        return;
      }
      stream.current = s;
      setCamera(true);
      requestAnimationFrame(async () => {
        const v = video.current;
        if (!v) return;
        v.srcObject = s;
        await v.play();
        const read = createQrReader();
        let reading = false;
        loop.current = window.setInterval(async () => {
          if (reading) return;
          reading = true;
          const text = await read(v).then((t) => t?.trim(), () => undefined).finally(() => { reading = false; });
          if (!text) return;
          const now = Date.now();
          if (last.current && last.current.code === text && now - last.current.at < 2000) return;
          last.current = { code: text, at: now };
          handler.current(text);
        }, 350);
      });
    } catch {
      setCamErr("Không mở được camera (cần HTTPS và quyền camera). Gõ mã hoặc dùng máy quét.");
      stop();
      setCamera(false);
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    const v = value.trim();
    if (!v) return;
    onScan(v);
    setValue("");
  }

  const ready = useHydrated();
  return (
    <div className="stack-sm">
      <form onSubmit={submit} className="row-wrap" role="search">
        <div className="search grow" style={{ minWidth: 220 }}>
          <Icon name="scan" size={20} className="icon-left" />
          <input
            className="input input-lg"
            style={{ paddingLeft: 42 }}
            aria-label={label}
            placeholder={placeholder ?? "Quét hoặc gõ mã rồi Enter"}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            readOnly={!ready} // a scanner types instantly: wait until React has taken over
            autoCapitalize="characters"
            autoComplete="off"
            spellCheck={false}
            autoFocus={autoFocus}
            disabled={busy}
          />
        </div>
        <Button type="submit" size="lg" icon="check" disabled={busy || !value.trim()}>OK</Button>
        {camera ? (
          <Button type="button" size="lg" variant="ghost" icon="x" onClick={() => { stop(); setCamera(false); }}>Tắt camera</Button>
        ) : (
          <Button type="button" size="lg" variant="outline" icon="camera" onClick={startCamera}>Camera</Button>
        )}
      </form>
      {camErr ? <span className="small muted">{camErr}</span> : null}
      {camera ? <video ref={video} className="scan-inline" playsInline muted /> : null}
    </div>
  );
}
