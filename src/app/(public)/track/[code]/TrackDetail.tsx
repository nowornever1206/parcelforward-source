"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { confirmQuoteAction, rejectQuoteAction } from "@/app/actions/customer";
import { Icon } from "@/components/icons/Icon";
import {
  Alert, Button, Card, CardBody, CardHead, KeyValue, Modal, StatusBadge, Textarea, Timeline,
  type TimelineItem,
} from "@/components/ui";
import { useLang } from "@/lib/i18n/LanguageProvider";
import { formatDateTime, formatKg, formatVnd } from "@/lib/format";
import type { QuoteState } from "@/lib/lifecycle";
import { PATH, STATUS_META, pathIndex, type OrderLabel } from "@/lib/status";

type Dims = { kg: number; l: number; w: number; h: number };

export type CustomerOrderView = {
  code: string;
  createdAt: string;
  label: OrderLabel;
  hasProblem: boolean;
  quoteState: QuoteState;
  rejectReason: string | null;
  times: { received: string | null; inspection: string | null; processed: string | null; dispatched: string | null; completed: string | null; cancelled: string | null };
  country: { nameVi: string; nameEn: string };
  recipient: { name: string; address: string; postal: string };
  parcels: { seq: number; declared: Dims; actual: Dims | null }[];
  items: { id: number; name: string; qty: number; declaredValueVnd: number }[];
  estimateVnd: number | null;
  official: { totalVnd: number; billableKg: number } | null;
  paidVnd: number;
  carrier: string | null;
  tracking: string | null;
  paymentInstructions: { vi: string; en: string };
  contact: { phone: string; email: string };
};

const dims = (d: Dims) => `${formatKg(d.kg)} · ${d.l}×${d.w}×${d.h} cm`;

export function TrackDetail({ order }: { order: CustomerOrderView }) {
  const { t, lang } = useLang();
  const router = useRouter();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [contactOpen, setContactOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [message, setMessage] = useState<"confirmed" | "rejected" | null>(null);

  const label = order.label;
  const awaiting = order.quoteState === "awaiting_confirmation" && order.official !== null;
  const rejected = order.quoteState === "rejected";
  const price = order.official?.totalVnd ?? order.estimateVnd ?? 0;
  const diff = order.official && order.estimateVnd !== null ? order.official.totalVnd - order.estimateVnd : 0;
  const owed = order.official ? Math.max(0, order.official.totalVnd - order.paidVnd) : null;
  const payText = lang === "vi" ? order.paymentInstructions.vi : order.paymentInstructions.en || order.paymentInstructions.vi;
  const contactText = [order.contact.phone, order.contact.email].filter(Boolean).join(" · ");

  // Progress: the normal path, with the confirmation step skipped when it was not needed.
  const path = PATH.filter((p) => !(p === "awaiting_confirmation" && order.quoteState === "not_required"));
  const timeOf: Partial<Record<OrderLabel, string | null>> = {
    created: order.createdAt,
    received: order.times.received,
    inspecting: order.times.inspection,
    awaiting_confirmation: order.quoteState === "not_required" ? null : order.times.processed,
    price_final: order.quoteState === "confirmed" || order.quoteState === "not_required" ? order.times.processed : null,
    dispatched: order.times.dispatched,
    completed: order.times.completed,
  };
  const current = label === "cancelled" ? 0 : path.indexOf(label) >= 0 ? path.indexOf(label) : pathIndex(label);
  const items: TimelineItem[] = path.map((p, i) => ({
    title: STATUS_META[p][lang],
    state: i < current ? "done" : i === current ? "current" : "todo",
    time: i <= current && timeOf[p] ? formatDateTime(timeOf[p] as string, lang) : undefined,
  }));
  if (label === "cancelled") items.splice(1, items.length - 1, { title: STATUS_META.cancelled[lang], state: "problem", time: order.times.cancelled ? formatDateTime(order.times.cancelled, lang) : undefined });

  async function act(kind: "confirm" | "reject") {
    setBusy(true);
    setFailure(null);
    const res = kind === "confirm" ? await confirmQuoteAction(order.code) : await rejectQuoteAction(order.code, reason);
    setBusy(false);
    setConfirmOpen(false);
    setRejectOpen(false);
    if (!res.ok) {
      setFailure(res.error);
      return;
    }
    setMessage(kind === "confirm" ? "confirmed" : "rejected");
    router.refresh();
  }

  return (
    <div className="pub-wrap stack-lg">
      <div>
        <Link href="/track" className="small row" style={{ width: "fit-content" }}>
          <Icon name="arrow-left" size={16} /> {t("td.back")}
        </Link>
      </div>

      <header className="spread" style={{ alignItems: "flex-start", flexWrap: "wrap" }}>
        <div>
          <div className="small muted">{formatDateTime(order.createdAt, lang)}</div>
          <h1 className="mono" data-testid="order-code">{order.code}</h1>
        </div>
        <div className="row-wrap">
          <StatusBadge label={label} lang={lang} large />
          {order.hasProblem ? <StatusBadge label="problem" lang={lang} /> : null}
        </div>
      </header>

      {failure ? <Alert tone="danger">{failure}</Alert> : null}
      {label === "cancelled" ? <Alert tone="warning">{t("td.cancelled")}</Alert> : null}
      {order.hasProblem && label !== "cancelled" ? <Alert tone="warning">{t("td.problem")}</Alert> : null}
      {message === "confirmed" ? <Alert tone="success">{t("td.confirmed")}</Alert> : null}
      {message === "rejected" || (rejected && !message) ? (
        <Alert tone="info">
          {t("td.rejected")} {order.rejectReason ? <span className="muted">{t("td.rejectedBefore")} {order.rejectReason}</span> : null}
        </Alert>
      ) : null}

      {awaiting && !message ? (
        <Card className="confirm-card">
          <CardBody>
            <div className="stack">
              <div className="row" style={{ alignItems: "flex-start" }}>
                <Icon name="clock" size={22} />
                <div>
                  <h2>{t("td.needConfirm")}</h2>
                  <p className="small muted" style={{ marginTop: 4 }}>{t("td.needConfirmD")}</p>
                </div>
              </div>
              <div className="quote-compare">
                <div>
                  <div className="small muted">{t("td.estimate")}</div>
                  <div className="price num">{formatVnd(order.estimateVnd ?? 0)}</div>
                </div>
                <Icon name="arrow-right" size={20} />
                <div>
                  <div className="small muted">{t("td.official")}</div>
                  <div className="price num strong">{formatVnd(price)}</div>
                </div>
                <div>
                  <div className="small muted">{t("td.diff")}</div>
                  <div className={`price num ${diff > 0 ? "up" : ""}`}>{diff > 0 ? "+" : ""}{formatVnd(diff)}</div>
                </div>
              </div>
              <div className="row-wrap">
                <Button size="lg" icon="check" onClick={() => setConfirmOpen(true)}>{t("td.confirm")}</Button>
                <Button size="lg" variant="outline" icon="x" onClick={() => setRejectOpen(true)}>{t("td.reject")}</Button>
                <Button size="lg" variant="ghost" icon="phone" onClick={() => setContactOpen(true)}>{t("td.contact")}</Button>
              </div>
            </div>
          </CardBody>
        </Card>
      ) : null}

      <div className="two-col">
        <Card>
          <CardHead title={t("td.progress")} icon="clock" as="h2" />
          <CardBody><Timeline items={items} /></CardBody>
        </Card>

        <div className="stack">
          <Card>
            <CardHead title={t("td.quote")} icon="tag" as="h2" />
            <CardBody>
              <KeyValue
                rows={[
                  [t("td.estimate"), <span key="e" className="num">{order.estimateVnd === null ? "—" : formatVnd(order.estimateVnd)}</span>],
                  ...(order.official
                    ? ([
                        [t("td.billable"), <span key="b" className="num">{formatKg(order.official.billableKg)}</span>],
                        [t("td.official"), <span key="o" className="num strong">{formatVnd(order.official.totalVnd)}</span>],
                      ] as [string, React.ReactNode][])
                    : []),
                  [t("td.paidOf"), <span key="p" className="num">{formatVnd(order.paidVnd)}</span>],
                  ...(owed !== null && owed > 0 ? ([[t("td.unpaid"), <span key="u" className="num strong">{formatVnd(owed)}</span>]] as [string, React.ReactNode][]) : []),
                ]}
              />
              {order.official && owed !== null && owed > 0 ? (
                <div style={{ marginTop: 12 }}>
                  <h3 className="small strong">{t("td.payInfo")}</h3>
                  <p className="small muted" style={{ whiteSpace: "pre-line", marginTop: 4 }}>{payText || t("td.payHelp")}</p>
                </div>
              ) : null}
            </CardBody>
          </Card>

          <Card>
            <CardHead title={t("td.parcels")} icon="box" as="h2" />
            <CardBody>
              <div className="stack">
                {order.parcels.map((p) => (
                  <div key={p.seq} className="parcel-row">
                    <strong>{t("td.parcel")} {p.seq}</strong>
                    <KeyValue rows={[[t("td.declared"), dims(p.declared)], ...(p.actual ? ([[t("td.measured"), dims(p.actual)]] as [string, string][]) : [])]} />
                  </div>
                ))}
              </div>
            </CardBody>
          </Card>

          <Card>
            <CardHead title={t("td.items")} icon="list" as="h2" />
            <CardBody>
              <ul className="plain-list">
                {order.items.map((it) => (
                  <li key={it.id} className="spread">
                    <span>{it.name} <span className="muted">× {it.qty}</span></span>
                    <span className="num small muted">{formatVnd(it.declaredValueVnd)}</span>
                  </li>
                ))}
              </ul>
            </CardBody>
          </Card>

          {order.carrier ? (
            <Card>
              <CardHead title={t("td.shipping")} icon="truck" as="h2" />
              <CardBody>
                <KeyValue rows={[[t("td.carrier"), order.carrier], [t("td.tracking"), <span key="t" className="mono">{order.tracking}</span>]]} />
              </CardBody>
            </Card>
          ) : null}

          <Card>
            <CardHead title={t("td.recipient")} icon="user" as="h2" />
            <CardBody>
              <p className="strong">{order.recipient.name}</p>
              <p className="small muted">{order.recipient.address} {order.recipient.postal}</p>
              <p className="small muted">{lang === "vi" ? order.country.nameVi : order.country.nameEn}</p>
            </CardBody>
          </Card>
        </div>
      </div>

      <Modal
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        title={t("td.confirmTitle")}
        cancelLabel={t("td.cancel")}
        confirmLabel={t("td.confirm")}
        confirmDisabled={busy}
        onConfirm={() => act("confirm")}
      >
        <p>{t("td.confirmBody")}</p>
        <p className="price num strong" style={{ marginTop: 12, fontSize: 24 }}>{formatVnd(price)}</p>
      </Modal>

      <Modal
        open={rejectOpen}
        onClose={() => setRejectOpen(false)}
        title={t("td.rejectTitle")}
        cancelLabel={t("td.cancel")}
        confirmLabel={t("td.reject")}
        danger
        confirmDisabled={busy || reason.trim().length === 0}
        onConfirm={() => act("reject")}
      >
        <p style={{ marginBottom: 12 }}>{t("td.rejectBody")}</p>
        <Textarea label={t("td.reason")} value={reason} onChange={(e) => setReason(e.target.value)} />
      </Modal>

      <Modal open={contactOpen} onClose={() => setContactOpen(false)} title={t("td.contact")} cancelLabel={t("td.close")}>
        <p>{contactText || t("td.contactInfo")}</p>
      </Modal>
    </div>
  );
}
