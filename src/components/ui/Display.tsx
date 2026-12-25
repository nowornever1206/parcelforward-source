import type { ReactNode } from "react";
import { Icon, type IconName } from "@/components/icons/Icon";
import { STATUS_META, type Lang, type OrderLabel } from "@/lib/status";

/* ---------- Card ---------- */
export function Card({ children, className = "", pad = false }: { children: ReactNode; className?: string; pad?: boolean }) {
  return <section className={`card ${pad ? "card-pad" : ""} ${className}`}>{children}</section>;
}

export function CardHead({ title, icon, action, as: Tag = "h2" }: { title: ReactNode; icon?: IconName; action?: ReactNode; as?: "h2" | "h3" }) {
  return (
    <div className="card-head">
      <Tag className={icon ? "card-title-icon" : undefined}>{icon ? <Icon name={icon} size={18} /> : null}{title}</Tag>
      {action}
    </div>
  );
}

export function CardBody({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`card-body ${className}`}>{children}</div>;
}

/* ---------- Stat card (dashboard) ---------- */
export function StatCard({
  label,
  value,
  icon,
  tone = "primary",
  trend,
  trendLabel,
}: {
  label: string;
  value: string;
  icon: IconName;
  tone?: "primary" | "success" | "warning" | "danger";
  trend?: number;
  trendLabel?: string;
}) {
  const dir = trend === undefined ? "flat" : trend > 0 ? "up" : trend < 0 ? "down" : "flat";
  return (
    <div className="card stat">
      <div className="stat-top">
        <span className={`stat-icon ${tone === "primary" ? "" : `is-${tone}`}`}>
          <Icon name={icon} size={18} />
        </span>
        <span>{label}</span>
      </div>
      <div className="stat-value">{value}</div>
      {trend !== undefined ? (
        <div className={`stat-trend ${dir}`}>
          <Icon name={dir === "down" ? "arrow-down" : "arrow-up"} size={14} />
          {Math.abs(trend).toLocaleString("vi-VN", { maximumFractionDigits: 1 })}%
          {trendLabel ? <span className="muted" style={{ fontWeight: 500 }}>&nbsp;{trendLabel}</span> : null}
        </div>
      ) : null}
    </div>
  );
}

/* ---------- Badges ---------- */
export function Badge({
  children,
  tone,
}: {
  children: ReactNode;
  tone?: "success" | "warning" | "danger" | "info" | "primary";
}) {
  return <span className={`badge ${tone ? `is-${tone}` : ""}`}>{children}</span>;
}

// An order status: text + icon + colour. Colour alone is never the only signal.
export function StatusBadge({ label, lang = "vi", large }: { label: OrderLabel; lang?: Lang; large?: boolean }) {
  const meta = STATUS_META[label];
  return (
    <span className={`status st-${label} ${large ? "status-lg" : ""}`}>
      <Icon name={meta.icon} size={large ? 16 : 14} />
      <span className="status-label">{meta[lang]}</span>
    </span>
  );
}

/* ---------- Alert ---------- */
const ALERT_ICON: Record<string, IconName> = { success: "check-circle", warning: "alert", danger: "x-circle", info: "info" };

export function Alert({
  tone,
  title,
  children,
  action,
}: {
  tone: "success" | "warning" | "danger" | "info";
  title?: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className={`alert is-${tone}`} role={tone === "danger" || tone === "warning" ? "alert" : "status"}>
      <Icon name={ALERT_ICON[tone]} size={20} />
      <div className="grow">
        {title ? <div className="alert-title">{title}</div> : null}
        {children ? <div>{children}</div> : null}
      </div>
      {action}
    </div>
  );
}

/* ---------- Sample data notice ---------- */
export function SampleNotice({ children = "Dữ liệu minh họa" }: { children?: ReactNode }) {
  return (
    <span className="sample-notice">
      <Icon name="info" size={14} />
      {children}
    </span>
  );
}

/* ---------- Empty state ---------- */
export function EmptyState({
  icon = "box",
  title,
  children,
  action,
}: {
  icon?: IconName;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="empty">
      <div className="empty-art">
        <Icon name={icon} size={38} />
      </div>
      <h3>{title}</h3>
      {children ? <p className="small" style={{ maxWidth: 360 }}>{children}</p> : null}
      {action}
    </div>
  );
}

/* ---------- Timeline ---------- */
export type TimelineItem = {
  title: string;
  time?: string;
  note?: string;
  state: "done" | "current" | "todo" | "problem";
};

export function Timeline({ items }: { items: TimelineItem[] }) {
  return (
    <ol className="timeline">
      {items.map((it, i) => (
        <li key={i} className={`tl-item is-${it.state}`} aria-current={it.state === "current" ? "step" : undefined}>
          <span className="tl-dot">
            {it.state === "done" ? <Icon name="check" size={14} /> : it.state === "problem" ? <Icon name="alert" size={13} /> : it.state === "current" ? <Icon name="dot" size={12} /> : null}
          </span>
          <div>
            <div className="tl-title">{it.title}</div>
            {it.time ? <div className="tl-time">{it.time}</div> : null}
            {it.note ? <div className="small" style={{ marginTop: 2 }}>{it.note}</div> : null}
          </div>
        </li>
      ))}
    </ol>
  );
}

/* ---------- Stepper (progress through a flow) ---------- */
export function Stepper({
  steps,
  current,
  onStepClick,
}: {
  steps: string[];
  current: number; // zero based
  onStepClick?: (index: number) => void;
}) {
  return (
    <ol className="stepper" aria-label="Tiến trình">
      {steps.map((label, i) => {
        const state = i < current ? "is-done" : i === current ? "is-current" : "";
        const inner = (
          <>
            <span className="step-dot">{i < current ? <Icon name="check" size={16} /> : i + 1}</span>
            <span className="step-label">{label}</span>
          </>
        );
        return (
          <li key={label} className={`step ${state}`} aria-current={i === current ? "step" : undefined}>
            {onStepClick && i < current ? (
              <button type="button" className="step-btn" onClick={() => onStepClick(i)}>
                {inner}
              </button>
            ) : (
              <span className="step-btn is-static">{inner}</span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/* ---------- Key / value list ---------- */
export function KeyValue({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="kv">
      {rows.map(([k, v]) => (
        <div key={k} style={{ display: "contents" }}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/* ---------- Skeleton ---------- */
export function Skeleton({ height = 16, width = "100%" }: { height?: number; width?: number | string }) {
  return <div className="skeleton" style={{ height, width }} aria-hidden="true" />;
}
