"use client";

import { useCallback, useEffect, useState } from "react";
import { DEFAULT_WAREHOUSE_QUALITY, parseStoredVideoQuality, VIDEO_QUALITY_KEY, videoConstraints, type VideoQuality } from "./quality";

const KEY = "pf.camera";

// Lets a packing station pick its camera (phone back camera, laptop camera or a fixed USB webcam)
// and remembers the choice on that device.
export function useCameras() {
  const [cameras, setCameras] = useState<{ id: string; label: string }[]>([]);
  const [cameraId, setCameraIdState] = useState("");
  const [quality, setQualityState] = useState<VideoQuality>(DEFAULT_WAREHOUSE_QUALITY);

  const refresh = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    const all = await navigator.mediaDevices.enumerateDevices();
    const vids = all.filter((d) => d.kind === "videoinput").map((d, i) => ({ id: d.deviceId, label: d.label || `Camera ${i + 1}` }));
    setCameras(vids);
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- device choice is a browser-only preference
    setCameraIdState(window.localStorage.getItem(KEY) ?? "");
    setQualityState(parseStoredVideoQuality(window.localStorage.getItem(VIDEO_QUALITY_KEY)));
    void refresh();
  }, [refresh]);

  const setCameraId = useCallback((id: string) => {
    setCameraIdState(id);
    window.localStorage.setItem(KEY, id);
  }, []);

  const setQuality = useCallback((q: VideoQuality) => {
    setQualityState(q);
    window.localStorage.setItem(VIDEO_QUALITY_KEY, q);
  }, []);

  const open = useCallback(
    async (audio: boolean) => {
      const size = videoConstraints(quality);
      const video: MediaTrackConstraints = cameraId ? { ...size, deviceId: { exact: cameraId } } : { ...size, facingMode: { ideal: "environment" } };
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video, audio });
      } catch (err) {
        if (!cameraId) throw err;
        // The saved camera was unplugged: fall back to the default one.
        stream = await navigator.mediaDevices.getUserMedia({ video: { ...size, facingMode: { ideal: "environment" } }, audio });
      }
      void refresh(); // labels become available after permission is granted
      return stream;
    },
    [cameraId, quality, refresh],
  );

  return { cameras, cameraId, setCameraId, quality, setQuality, open };
}
