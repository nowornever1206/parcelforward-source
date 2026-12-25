"use client";

import { useState } from "react";
import { Icon } from "@/components/icons/Icon";
import { Alert, Button, ButtonLink, Card, CardBody } from "@/components/ui";
import { useLang } from "@/lib/i18n/LanguageProvider";

type Warehouse = { address: string; instructionsVi: string; instructionsEn: string; phone: string; email: string };

export function DoneContent({ code, qrSvg, warehouse }: { code: string; qrSvg: string; warehouse: Warehouse }) {
  const { t, lang } = useLang();
  const [copied, setCopied] = useState(false);
  const instructions = lang === "vi" ? warehouse.instructionsVi : warehouse.instructionsEn || warehouse.instructionsVi;

  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      /* clipboard may be unavailable; the code is visible on screen anyway */
    }
  }

  return (
    <div className="pub-wrap">
      <div className="narrow stack-lg">
        <div className="done-head">
          <span className="done-check"><Icon name="check" size={30} /></span>
          <h1>{t("d.title")}</h1>
          <p className="muted">{t("d.sub")}</p>
        </div>

        <Card>
          <CardBody>
            <div className="done-code">
              <div className="stack-sm" style={{ alignItems: "center", textAlign: "center" }}>
                <span className="small muted">{t("d.code")}</span>
                <strong className="mono big-code" data-testid="order-code">{code}</strong>
                <Button variant="secondary" size="sm" icon={copied ? "check" : "file"} onClick={copy}>
                  {copied ? t("d.copied") : t("d.copy")}
                </Button>
              </div>
              <div className="stack-sm" style={{ alignItems: "center" }}>
                <div className="qr" role="img" aria-label={`${t("d.qr")}: ${code}`} dangerouslySetInnerHTML={{ __html: qrSvg }} />
                <span className="tiny muted">{t("d.qr")}</span>
              </div>
            </div>
          </CardBody>
        </Card>

        <Card>
          <CardBody>
            <h2 style={{ marginBottom: 12 }}>{t("d.next")}</h2>
            <ol className="num-list">
              <li>{t("d.n1")}</li>
              <li>{t("d.n2")}</li>
              <li>{t("d.n3")}</li>
            </ol>
            <div style={{ marginTop: 16 }}>
              {warehouse.address ? (
                <div className="review">
                  <h3>{t("d.addr")}</h3>
                  <p style={{ whiteSpace: "pre-line" }}>{warehouse.address}</p>
                  {instructions ? <p className="small muted" style={{ whiteSpace: "pre-line", marginTop: 8 }}>{instructions}</p> : null}
                </div>
              ) : (
                <Alert tone="warning">{t("d.noAddr")}</Alert>
              )}
            </div>
            {warehouse.phone || warehouse.email ? (
              <p className="small" style={{ marginTop: 12 }}>
                {t("d.contact")}: {[warehouse.phone, warehouse.email].filter(Boolean).join(" · ")}
              </p>
            ) : null}
          </CardBody>
        </Card>

        <div className="row-wrap">
          <ButtonLink href={`/track/${code}`} iconRight="arrow-right" size="lg">{t("d.track")}</ButtonLink>
          <ButtonLink href="/ship/new" variant="outline" size="lg" icon="plus">{t("d.another")}</ButtonLink>
        </div>
      </div>
    </div>
  );
}
