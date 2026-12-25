import { C_STAGES, cStageOf, customerStatusText, type CStatus } from "@/lib/c/labels";

/** Five-step bar: filled up to the stage reached. Problem states (blocked, refused) colour the current step red. */
export function OrderProgress({ status }: { status: CStatus }) {
  const at = cStageOf(status);
  if (at < 0) return null;
  const bad = status === "blocked" || status === "refused";
  return (
    <div className="order-progress" role="img" aria-label={`Bước ${at + 1}/${C_STAGES.length}: ${C_STAGES[at]}`}>
      {C_STAGES.map((s, i) => <span key={s} className={i < at ? "done" : i === at ? (bad ? "bad" : "now") : undefined} />)}
    </div>
  );
}

/** Vertical timeline for the customer page. */
export function OrderTimeline({ status, statusVi }: { status: CStatus; statusVi: string }) {
  const at = cStageOf(status);
  if (at < 0) return null;
  const bad = status === "blocked" || status === "refused";
  return (
    <ol className="order-timeline" aria-label="Tiến trình đơn">
      {C_STAGES.map((s, i) => (
        <li key={s} className={i < at ? "done" : i === at ? (bad ? "bad" : "now") : undefined} aria-current={i === at ? "step" : undefined}>
          <span className="dot" aria-hidden="true" />
          <span className="tl-label">{s}</span>
          {i === at ? <span className="tiny muted">{customerStatusText(status, statusVi)}</span> : null}
        </li>
      ))}
    </ol>
  );
}
