"use client";

import type { ReactNode } from "react";
import { Alert } from "@/components/ui";
import { useLang } from "@/lib/i18n/LanguageProvider";
import { TrackForm } from "./TrackForm";

export function TrackLookup({ initialCode = "", sessionNeeded, top }: { initialCode?: string; sessionNeeded?: boolean; /** The customer header. */ top?: ReactNode }) {
  const { t } = useLang();
  return (
    <div className="pub-wrap">
      <div className="narrow">
        {top ? <div style={{ marginBottom: 20 }}>{top}</div> : null}
        <h1>{t("track.title")}</h1>
        <p className="muted" style={{ margin: "6px 0 20px" }}>{t("track.sub")}</p>
        {sessionNeeded ? <div style={{ marginBottom: 16 }}><Alert tone="info">{t("track.session")}</Alert></div> : null}
        <div className="card card-pad">
          <TrackForm key={initialCode} initialCode={initialCode} />
        </div>
      </div>
    </div>
  );
}
