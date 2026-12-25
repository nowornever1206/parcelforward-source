"use client";

import dynamic from "next/dynamic";
import { useState } from "react";
import type { SceneState } from "./ParcelScene";

const ParcelScene = dynamic(() => import("./ParcelScene"), { ssr: false });

/** Reserved frame for the hero pile. The SVG pile shows first and stays if WebGL is missing or lost. */
export function HeroStage() {
  const [state, setState] = useState<SceneState>("loading");
  return (
    <div className="lp-stage" data-scene={state}>
      <svg className="lp-fallback" viewBox="0 0 320 240" aria-hidden="true" fill="#23272e" stroke="#4a5261" strokeWidth="2" strokeLinejoin="round">
        <ellipse cx="160" cy="222" rx="140" ry="12" fill="#000" opacity="0.14" stroke="none" />
        <rect x="40" y="140" width="110" height="80" />
        <rect x="150" y="150" width="90" height="70" />
        <rect x="240" y="165" width="60" height="55" />
        <rect x="70" y="80" width="85" height="60" />
        <rect x="155" y="95" width="70" height="55" />
        <rect x="90" y="35" width="60" height="45" />
        <path d="M40 158H150M70 93H155M240 177H300" stroke="#7fe3ff" />
      </svg>
      {state !== "failed" && <ParcelScene onState={setState} />}
    </div>
  );
}
