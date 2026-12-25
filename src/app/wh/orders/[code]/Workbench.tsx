"use client";

import Link from "next/link";
import { useState } from "react";
import {
  dispatchAction, extraItemAction, finalizeAction, itemResultAction, measurementsAction, openIncidentAction,
  receiveAction, shipmentAction, startInspectionAction,
} from "@/app/actions/warehouse";
import { Icon } from "@/components/icons/Icon";
import { MediaCapture } from "@/components/media/MediaCapture";
import { useServerAction } from "@/components/useServerAction";
import {
  Alert, Badge, Button, Card, CardBody, CardHead, Input, KeyValue, Modal, NumberStepper, Select, Stepper, StatusBadge, Textarea,
} from "@/components/ui";
import { formatDateTime, formatKg, formatVnd } from "@/lib/format";
import { INCIDENT_TYPES, STAGE_VI } from "@/lib/lifecycle";
import { computeQuote, type PricingConfig } from "@/lib/pricing";
import { billableKgOfParcel, volumetricKg } from "@/lib/weight";
import type { OrderDetail } from "@/server/orders";

const STEPS = ["Nhận hàng", "Kiểm hàng", "Đo & đóng gói", "Giá & chốt", "Gửi đi"];
type ItemResult = "ok" | "missing" | "wrong" | "damaged";

const CHOICES: { key: ItemResult; label: string; cls: string; icon: "check" | "minus" | "x" | "alert" }[] = [
  { key: "ok", label: "Đúng", cls: "is-ok", icon: "check" },
  { key: "missing", label: "Thiếu", cls: "is-bad", icon: "minus" },
  { key: "wrong", label: "Sai", cls: "is-bad", icon: "x" },
  { key: "damaged", label: "Hỏng", cls: "is-warn", icon: "alert" },
];

function stepFor(o: OrderDetail): number {
  switch (o.stage) {
    case "created": return 0;
    case "received": return 1;
    case "inspecting": return o.items.every((i) => i.result) ? 2 : 1;
    case "processed": return o.quoteState === "confirmed" || o.quoteState === "not_required" ? 4 : 3;
    default: return 4;
  }
}

type PForm = { w: string; l: string; wd: string; h: string };
const n = (s: string) => Number(s.replace(",", ".").trim());
const pos = (s: string) => s.trim() !== "" && Number.isFinite(n(s)) && n(s) > 0;
const STEP_VI: Record<string, string> = { receive: "Nhận hàng", inspect: "Kiểm hàng", pack: "Đóng gói", other: "Khác" };

export function Workbench({
  order, pricing, thresholdVnd, maxVideoSeconds, minReceivePhotos, staffName,
}: {
  order: OrderDetail;
  pricing: PricingConfig | null;
  thresholdVnd: number;
  maxVideoSeconds: number;
  minReceivePhotos: number;
  staffName: string;
}) {
  const [step, setStep] = useState(() => stepFor(order));
  const { busy, setBusy, error, setError, notice, setNotice, run, refresh } = useServerAction();

  const closed = ["dispatched", "completed", "cancelled"].includes(order.stage);
  const editable = order.stage === "inspecting";

  /* 1. receive */
  const [count, setCount] = useState(order.receivedParcelCount ?? order.parcels.length);
  const [countNote, setCountNote] = useState("");
  const countDiff = count !== order.parcels.length;
  const receivePhotos = order.media.filter((m) => m.step === "receive" && m.kind === "photo").length;

  /* 2. inspect */
  const [drafts, setDrafts] = useState<Record<number, { result: ItemResult; note: string; qty: string }>>({});
  const [extraName, setExtraName] = useState("");
  const [extraQty, setExtraQty] = useState(1);
  const inspected = order.items.filter((i) => i.result).length;

  async function markAllOk() {
    let version = order.version;
    setBusy(true);
    setError(null);
    for (const it of order.items.filter((i) => !i.result)) {
      const res = await itemResultAction(order.code, version, it.id, "ok", it.qty, "");
      if (!res.ok) {
        setError(res.error);
        break;
      }
      version += 1; // each saved result bumps the order version by one
    }
    setBusy(false);
    refresh();
  }

  /* 3. measure */
  const [parcels, setParcels] = useState<PForm[]>(() =>
    order.parcels.map((p) => (p.actual ? { w: String(p.actual.kg), l: String(p.actual.l), wd: String(p.actual.w), h: String(p.actual.h) } : { w: "", l: "", wd: "", h: "" })),
  );
  const divisor = pricing?.divisor;
  const calc = parcels.map((p) => {
    if (!(pos(p.w) && pos(p.l) && pos(p.wd) && pos(p.h))) return null;
    const parcel = { actualKg: n(p.w), lengthCm: n(p.l), widthCm: n(p.wd), heightCm: n(p.h) };
    return { parcel, vol: volumetricKg(parcel, divisor), billable: billableKgOfParcel(parcel, divisor) };
  });
  const allFilled = calc.every(Boolean);
  const unsaved = order.parcels.some((p, i) => {
    const f = parcels[i];
    return !p.actual || p.actual.kg !== n(f.w) || p.actual.l !== n(f.l) || p.actual.w !== n(f.wd) || p.actual.h !== n(f.h);
  });
  const packVideos = order.media.filter((m) => m.step === "pack" && m.kind === "video").length;
  const packPhotos = order.media.filter((m) => m.step === "pack" && m.kind === "photo").length;

  /* 4. price preview from the saved measurements (the server recalculates on finalize) */
  const savedQuote = (() => {
    if (!pricing || order.parcels.some((p) => !p.actual)) return null;
    const r = computeQuote(order.parcels.map((p) => ({ actualKg: p.actual!.kg, lengthCm: p.actual!.l, widthCm: p.actual!.w, heightCm: p.actual!.h })), pricing);
    return r.ok ? r.quote : null;
  })();
  const estimate = order.estimate?.totalVnd ?? 0;
  const officialShown = order.official?.totalVnd ?? savedQuote?.totalVnd ?? null;
  const diff = officialShown === null ? null : officialShown - estimate;
  const [finalOpen, setFinalOpen] = useState(false);

  /* 5. dispatch */
  const [carrier, setCarrier] = useState(order.carrier ?? "");
  const [tracking, setTracking] = useState(order.tracking ?? "");
  const [dispatchOpen, setDispatchOpen] = useState(false);
  const shipmentSaved = !!order.carrier && order.carrier === carrier.trim() && order.tracking === tracking.trim();
  const canDispatch = order.dispatchChecks.every(([, ok]) => ok) && shipmentSaved;

  /* incidents */
  const [incOpen, setIncOpen] = useState(false);
  const [incType, setIncType] = useState("other");
  const [incReason, setIncReason] = useState("");
  const openIncidents = order.incidents.filter((i) => i.status === "open");

  return (
    <div className="stack-lg">
      <div className="wb-head">
        <div className="spread" style={{ flexWrap: "wrap" }}>
          <div>
            <Link href="/wh/orders" className="small row" style={{ width: "fit-content" }}><Icon name="arrow-left" size={16} /> Đơn hàng</Link>
            <h1 className="mono" style={{ marginTop: 4 }}>{order.code}</h1>
            <p className="small muted">{order.sender.name} · {order.country.nameVi} · {order.parcels.length} kiện khai · {STAGE_VI[order.stage]}</p>
          </div>
          <div className="stack-sm" style={{ alignItems: "flex-end" }}>
            <div className="row-wrap">
              <StatusBadge label={order.label} large />
              {order.hasProblem ? <StatusBadge label="problem" /> : null}
            </div>
            {!closed ? <Button size="sm" variant="outline" icon="alert" onClick={() => setIncOpen(true)}>Báo sự cố</Button> : null}
          </div>
        </div>
        <div className="card card-pad" style={{ marginTop: 14 }}>
          <Stepper steps={STEPS} current={step} onStepClick={setStep} />
        </div>
      </div>

      {error ? <Alert tone="danger">{error}</Alert> : null}
      {notice ? <Alert tone="success">{notice}</Alert> : null}
      {order.stage === "cancelled" ? <Alert tone="warning" title="Đơn đã hủy">{order.cancelReason}</Alert> : null}
      {openIncidents.length > 0 ? (
        <Alert tone={openIncidents.some((i) => i.blocking) ? "danger" : "warning"} title={`Sự cố đang mở (${openIncidents.length})`}>
          <ul className="plain-list">
            {openIncidents.map((i) => <li key={i.id}>• <strong>{i.typeVi}</strong>{i.blocking ? " (chặn)" : ""}: {i.reason}</li>)}
          </ul>
          <span className="small">Chỉ admin đóng được sự cố.</span>
        </Alert>
      ) : null}

      {/* ---------- 1. Receive ---------- */}
      {step === 0 ? (
        <Card>
          <CardHead title="1. Nhận hàng" as="h2" />
          <CardBody>
            <div className="stack-lg">
              <KeyValue rows={[["Người gửi", `${order.sender.name} · ${order.sender.phone}`], ["Nước nhận", order.country.nameVi], ["Số kiện khai", String(order.parcels.length)], ["Hàng khai", order.items.map((i) => `${i.name} × ${i.qty}`).join(", ")]]} />
              {order.stage === "created" ? (
                <>
                  <div className="stack-sm">
                    <span className="field-label">Số kiện thực nhận</span>
                    <NumberStepper label="Số kiện thực nhận" value={count} onChange={setCount} min={1} max={50} large />
                  </div>
                  {countDiff ? <Alert tone="warning" title="Lệch số kiện so với khai báo">Ghi chú là bắt buộc. Hệ thống mở sự cố nhưng vẫn cho xử lý tiếp.</Alert> : null}
                  {countDiff ? <Textarea label="Ghi chú lệch số kiện" required value={countNote} onChange={(e) => setCountNote(e.target.value)} /> : null}
                  <div className="stack-sm">
                    <span className="field-label">Ảnh kiện đến {minReceivePhotos > 0 ? `(tối thiểu ${minReceivePhotos})` : "(không bắt buộc)"}</span>
                    <MediaCapture orderCode={order.code} step="receive" maxVideoSeconds={maxVideoSeconds} video={false} onUploaded={() => refresh()} />
                    <span className="tiny muted">Đã tải lên {receivePhotos} ảnh.</span>
                  </div>
                  <Button
                    size="lg"
                    icon="check"
                    loading={busy}
                    disabled={countDiff && !countNote.trim()}
                    onClick={() => run(() => receiveAction(order.code, order.version, count, countNote), () => setStep(1))}
                  >
                    Xác nhận đã nhận {count} kiện
                  </Button>
                </>
              ) : (
                <Alert tone="success">
                  Đã nhận {order.receivedParcelCount} kiện{order.times.received ? ` lúc ${formatDateTime(order.times.received)}` : ""}.{order.receiveNote ? ` Ghi chú: ${order.receiveNote}` : ""}
                </Alert>
              )}
            </div>
          </CardBody>
        </Card>
      ) : null}

      {/* ---------- 2. Inspect ---------- */}
      {step === 1 ? (
        <Card>
          <CardHead title="2. Kiểm hàng" as="h2" action={<Badge tone={inspected === order.items.length ? "success" : "info"}>Đã kiểm {inspected}/{order.items.length}</Badge>} />
          <CardBody>
            <div className="stack">
              {order.stage === "created" ? <Alert tone="info">Xác nhận nhận hàng ở bước 1 trước.</Alert> : null}
              {order.stage === "received" ? (
                <>
                  <Alert tone="info" title="Chưa bắt đầu kiểm">Bấm &quot;Bắt đầu kiểm&quot; để chuyển đơn sang Đang kiểm &amp; đóng gói.</Alert>
                  <Button size="lg" icon="search" loading={busy} onClick={() => run(() => startInspectionAction(order.code, order.version))}>Bắt đầu kiểm</Button>
                </>
              ) : null}
              {order.stage !== "created" && order.stage !== "received" ? (
                <>
                  {editable && inspected < order.items.length ? (
                    <div className="row-wrap">
                      <Button variant="secondary" icon="check" loading={busy} onClick={markAllOk}>Đánh dấu tất cả còn lại là đúng</Button>
                    </div>
                  ) : null}
                  {order.items.map((it) => {
                    const draft = drafts[it.id];
                    const shown = draft?.result ?? (it.result as ItemResult | null);
                    return (
                      <fieldset key={it.id} className="group">
                        <legend>{it.name}</legend>
                        <div className="spread small muted"><span>Khai báo: {it.qty} · {it.categoryVi ?? ""}</span>{it.result ? <span>Đã lưu: {CHOICES.find((c) => c.key === it.result)?.label}</span> : null}</div>
                        <div className="choice-group" role="group" aria-label={`Kết quả kiểm: ${it.name}`}>
                          {CHOICES.map((c) => (
                            <button
                              key={c.key}
                              type="button"
                              className={`choice ${c.cls}`}
                              aria-pressed={shown === c.key}
                              disabled={!editable || busy}
                              onClick={() => {
                                if (c.key === "ok") {
                                  setDrafts((d) => { const rest = { ...d }; delete rest[it.id]; return rest; });
                                  void run(() => itemResultAction(order.code, order.version, it.id, "ok", it.qty, ""));
                                } else {
                                  setDrafts((d) => ({ ...d, [it.id]: { result: c.key, note: d[it.id]?.note ?? it.note ?? "", qty: d[it.id]?.qty ?? String(it.actualQty ?? "") } }));
                                }
                              }}
                            >
                              <Icon name={c.icon} size={18} />
                              {c.label}
                            </button>
                          ))}
                        </div>
                        {it.note && !draft ? <p className="small muted">Ghi chú: {it.note}</p> : null}
                        {draft ? (
                          <div className="stack-sm">
                            <div className="grid-2">
                              <Input label="Số lượng thực tế" inputMode="numeric" value={draft.qty} onChange={(e) => setDrafts((d) => ({ ...d, [it.id]: { ...draft, qty: e.target.value } }))} />
                            </div>
                            <Textarea label="Ghi chú sai lệch (bắt buộc)" value={draft.note} onChange={(e) => setDrafts((d) => ({ ...d, [it.id]: { ...draft, note: e.target.value } }))} />
                            <div className="row-wrap">
                              <Button
                                icon="check"
                                loading={busy}
                                disabled={!draft.note.trim()}
                                onClick={() => run(
                                  () => itemResultAction(order.code, order.version, it.id, draft.result, draft.qty.trim() === "" ? null : Math.max(0, Math.round(n(draft.qty))), draft.note),
                                  () => setDrafts((d) => { const rest = { ...d }; delete rest[it.id]; return rest; }),
                                )}
                              >
                                Lưu kết quả
                              </Button>
                              <Button variant="ghost" onClick={() => setDrafts((d) => { const rest = { ...d }; delete rest[it.id]; return rest; })}>Bỏ</Button>
                            </div>
                            {draft.result === "damaged" ? <span className="tiny muted">Hàng hỏng: mở sự cố nhưng đơn vẫn xử lý tiếp.</span> : <span className="tiny muted">Hàng thiếu / sai: mở sự cố và chặn chốt đơn tới khi admin đóng sự cố.</span>}
                          </div>
                        ) : null}
                      </fieldset>
                    );
                  })}

                  <div className="stack-sm">
                    <span className="field-label">Hàng phát sinh (ngoài khai báo)</span>
                    {editable ? (
                      <div className="row-wrap">
                        <div style={{ flex: "1 1 220px" }}>
                          <input className="input" aria-label="Tên hàng phát sinh" placeholder="Tên hàng phát sinh" value={extraName} onChange={(e) => setExtraName(e.target.value)} />
                        </div>
                        <NumberStepper label="Số lượng hàng phát sinh" value={extraQty} onChange={setExtraQty} min={1} max={999} />
                        <Button variant="secondary" icon="plus" loading={busy} disabled={!extraName.trim()} onClick={() => run(() => extraItemAction(order.code, order.version, extraName, extraQty), () => { setExtraName(""); setExtraQty(1); })}>
                          Thêm
                        </Button>
                      </div>
                    ) : null}
                    {order.extras.length > 0 ? (
                      <ul className="plain-list">
                        {order.extras.map((x) => <li key={x.id} className="spread"><span>{x.name} × {x.qty}</span><Badge tone="danger">Hàng thừa</Badge></li>)}
                      </ul>
                    ) : <span className="tiny muted">Không có.</span>}
                  </div>

                  {editable ? (
                    <div className="stack-sm">
                      <span className="field-label">Ảnh kiểm hàng / ảnh sai lệch</span>
                      <MediaCapture orderCode={order.code} step="inspect" maxVideoSeconds={maxVideoSeconds} stamp={{ orderCode: order.code, staffName }} onUploaded={() => refresh()} />
                    </div>
                  ) : null}
                </>
              ) : null}
            </div>
          </CardBody>
        </Card>
      ) : null}

      {/* ---------- 3. Measure and pack ---------- */}
      {step === 2 ? (
        <div className="stack-lg">
          <Card>
            <CardHead title="3. Đo kiện" as="h2" action={<Badge tone="info">{formatKg(calc.reduce((s, c) => s + (c?.billable ?? 0), 0))} tính cước</Badge>} />
            <CardBody>
              <div className="stack">
                {!editable ? <Alert tone="info">{order.stage === "processed" || closed ? "Số đo đã khóa sau khi chốt. Chỉ admin mở lại được." : "Bắt đầu kiểm ở bước 2 trước khi đo."}</Alert> : null}
                {parcels.map((p, i) => (
                  <fieldset key={order.parcels[i].id} className="group">
                    <legend>Kiện {order.parcels[i].seq}</legend>
                    <div className="small muted">Khách khai: {formatKg(order.parcels[i].declared.kg)} · {order.parcels[i].declared.l}×{order.parcels[i].declared.w}×{order.parcels[i].declared.h} cm</div>
                    <div className="grid-4 parcel-grid">
                      <Input label="Cân thực" affix="kg" inputMode="decimal" large disabled={!editable} value={p.w} onChange={(e) => setParcels((all) => all.map((x, j) => (j === i ? { ...x, w: e.target.value } : x)))} />
                      <Input label="Dài" affix="cm" inputMode="decimal" large disabled={!editable} value={p.l} onChange={(e) => setParcels((all) => all.map((x, j) => (j === i ? { ...x, l: e.target.value } : x)))} />
                      <Input label="Rộng" affix="cm" inputMode="decimal" large disabled={!editable} value={p.wd} onChange={(e) => setParcels((all) => all.map((x, j) => (j === i ? { ...x, wd: e.target.value } : x)))} />
                      <Input label="Cao" affix="cm" inputMode="decimal" large disabled={!editable} value={p.h} onChange={(e) => setParcels((all) => all.map((x, j) => (j === i ? { ...x, h: e.target.value } : x)))} />
                    </div>
                    <div className="calc-line">
                      <span>Cân thể tích: <strong className="num">{calc[i] ? formatKg(calc[i]!.vol) : "—"}</strong></span>
                      <span>Cân tính cước (làm tròn lên 0,5 kg): <strong className="num">{calc[i] ? formatKg(calc[i]!.billable) : "—"}</strong></span>
                    </div>
                  </fieldset>
                ))}
                {editable ? (
                  <Button
                    size="lg"
                    icon="check"
                    loading={busy}
                    disabled={!allFilled || !unsaved}
                    onClick={() => run(
                      () => measurementsAction(order.code, order.version, order.parcels.map((p, i) => ({ id: p.id, kg: n(parcels[i].w), l: n(parcels[i].l), w: n(parcels[i].wd), h: n(parcels[i].h) }))),
                      () => setNotice("Đã lưu số đo."),
                    )}
                  >
                    {unsaved ? "Lưu số đo" : "Đã lưu số đo"}
                  </Button>
                ) : null}
              </div>
            </CardBody>
          </Card>

          <Card>
            <CardHead title="Đóng gói & video bằng chứng" as="h2" />
            <CardBody>
              <div className="stack">
                <div className="row-wrap small">
                  <Badge tone={packVideos >= order.minPackVideos ? "success" : "danger"}>{packVideos > 0 ? `${packVideos} video đóng gói` : "Chưa có video đóng gói"}</Badge>
                  <Badge>{packPhotos} ảnh đóng gói</Badge>
                  <span className="tiny muted">Cần tối thiểu {order.minPackVideos} video trước khi chốt.</span>
                </div>
                {editable ? (
                  <MediaCapture orderCode={order.code} step="pack" maxVideoSeconds={maxVideoSeconds} stamp={{ orderCode: order.code, staffName }} onUploaded={() => refresh()} />
                ) : null}
              </div>
            </CardBody>
          </Card>
        </div>
      ) : null}

      {/* ---------- 4. Price and finalize ---------- */}
      {step === 3 ? (
        <Card>
          <CardHead title="4. Giá & chốt xử lý" as="h2" />
          <CardBody>
            <div className="stack-lg">
              <div className="quote-compare">
                <div>
                  <div className="small muted">Giá ước tính của khách</div>
                  <div className="price num">{formatVnd(estimate)}</div>
                </div>
                <Icon name="arrow-right" size={20} />
                <div>
                  <div className="small muted">{order.official ? "Giá chính thức" : "Giá chính thức (dự kiến)"}</div>
                  <div className="price num strong" data-testid="official-price">{officialShown === null ? "—" : formatVnd(officialShown)}</div>
                </div>
                <div>
                  <div className="small muted">Chênh lệch</div>
                  <div className="price num">{diff === null ? "—" : `${diff > 0 ? "+" : ""}${formatVnd(diff)}`}</div>
                </div>
              </div>

              {order.stage === "processed" ? (
                order.quoteState === "awaiting_confirmation" ? (
                  <Alert tone="warning" title="Chờ khách xác nhận giá">Chênh lệch vượt ngưỡng {formatVnd(thresholdVnd)}. Khách xác nhận hoặc từ chối trên trang tra cứu.</Alert>
                ) : order.quoteState === "rejected" ? (
                  <Alert tone="danger" title="Khách từ chối giá">{order.rejectReason} Admin sẽ liên hệ khách.</Alert>
                ) : (
                  <Alert tone="success">Đã chốt xử lý kho, giá đã chốt.</Alert>
                )
              ) : diff !== null ? (
                Math.abs(diff) > thresholdVnd ? (
                  <Alert tone="warning" title="Sẽ cần khách xác nhận giá">Chênh lệch vượt ngưỡng {formatVnd(thresholdVnd)}. Sau khi chốt, đơn chuyển sang Chờ xác nhận giá.</Alert>
                ) : (
                  <Alert tone="info" title="Không cần khách xác nhận">Chênh lệch trong ngưỡng {formatVnd(thresholdVnd)}. Sau khi chốt, giá được coi là đã chốt.</Alert>
                )
              ) : (
                <Alert tone="info">Lưu số đo mọi kiện ở bước 3 để tính giá chính thức.</Alert>
              )}

              <KeyValue rows={[["Kết quả kiểm", `${inspected}/${order.items.length} mặt hàng`], ["Video đóng gói", String(packVideos)], ["Trạng thái", STAGE_VI[order.stage]]]} />

              {order.stage === "inspecting" ? (
                <>
                  {order.finalizeBlockers.length > 0 ? (
                    <Alert tone="danger" title="Chưa thể chốt xử lý kho">
                      <ul className="plain-list">{order.finalizeBlockers.map((b) => <li key={b}>• {b}</li>)}</ul>
                    </Alert>
                  ) : null}
                  <Button size="lg" icon="check" loading={busy} disabled={order.finalizeBlockers.length > 0 || unsaved} onClick={() => setFinalOpen(true)}>Chốt xử lý kho</Button>
                </>
              ) : null}
            </div>
          </CardBody>
        </Card>
      ) : null}

      {/* ---------- 5. Dispatch ---------- */}
      {step === 4 ? (
        <Card>
          <CardHead title="5. Gửi đi" as="h2" />
          <CardBody>
            <div className="stack-lg">
              <ul className="plain-list">
                {order.dispatchChecks.map(([text, ok]) => (
                  <li key={text} className="row">
                    <span className={`check-dot ${ok ? "is-ok" : ""}`}><Icon name={ok ? "check" : "x"} size={14} /></span>
                    <span className={ok ? "" : "muted"}>{text}</span>
                    <span className="sr-only">{ok ? "Đạt" : "Chưa đạt"}</span>
                  </li>
                ))}
              </ul>
              {order.priceVnd !== null && order.paidVnd < order.priceVnd && order.stage === "processed" ? (
                <Alert tone="info">Đã thu {formatVnd(order.paidVnd)} / {formatVnd(order.priceVnd)}. Chỉ admin ghi nhận thanh toán.</Alert>
              ) : null}
              <div className="grid-2">
                <Input label="Hãng vận chuyển" large value={carrier} onChange={(e) => setCarrier(e.target.value)} disabled={order.stage !== "processed"} />
                <Input label="Mã vận đơn (tracking)" large value={tracking} onChange={(e) => setTracking(e.target.value)} disabled={order.stage !== "processed"} />
              </div>
              {order.stage === "processed" ? (
                <div className="row-wrap">
                  <Button
                    size="lg"
                    variant="secondary"
                    loading={busy}
                    disabled={!carrier.trim() || !tracking.trim() || shipmentSaved}
                    onClick={() => run(() => shipmentAction(order.code, order.version, carrier, tracking), (d) => {
                      if (d.duplicateOf) setError(`Lưu ý: mã tracking này đã dùng cho đơn ${d.duplicateOf}. Kiểm tra lại nếu nhập nhầm.`);
                    })}
                  >
                    {shipmentSaved ? "Đã lưu vận chuyển" : "Lưu thông tin vận chuyển"}
                  </Button>
                  <Button size="lg" icon="plane" loading={busy} disabled={!canDispatch} onClick={() => setDispatchOpen(true)}>Đánh dấu đã gửi</Button>
                </div>
              ) : order.stage === "dispatched" || order.stage === "completed" ? (
                <Alert tone="success">Đã gửi đi{order.times.dispatched ? ` lúc ${formatDateTime(order.times.dispatched)}` : ""}.</Alert>
              ) : (
                <Alert tone="info">Chốt xử lý kho ở bước 4 trước khi gửi.</Alert>
              )}
            </div>
          </CardBody>
        </Card>
      ) : null}

      {order.media.length > 0 ? (
        <Card>
          <CardHead title={`Ảnh & video của đơn (${order.media.length})`} as="h2" />
          <CardBody>
            <ul className="file-list">
              {order.media.map((m) => (
                <li key={m.id} className="file-item">
                  <span className="file-thumb"><Icon name={m.kind === "video" ? "video" : "image"} size={18} /></span>
                  <div style={{ minWidth: 0 }}>
                    <div className="small strong">{m.kind === "video" ? "Video" : "Ảnh"} · {STEP_VI[m.step] ?? m.step}</div>
                    <div className="tiny muted">{m.by} · {formatDateTime(m.at)} · {(m.sizeBytes / 1048576).toFixed(1)} MB</div>
                  </div>
                  <a className="btn btn-outline btn-sm" href={`/api/media/${m.id}`} target="_blank" rel="noreferrer">Xem</a>
                </li>
              ))}
            </ul>
          </CardBody>
        </Card>
      ) : null}

      <div className="wb-actions">
        <Button variant="outline" size="lg" icon="arrow-left" disabled={step === 0} onClick={() => setStep(step - 1)}>Quay lại</Button>
        {step < 4 ? <Button size="lg" iconRight="arrow-right" onClick={() => setStep(step + 1)}>Bước tiếp</Button> : <span />}
      </div>

      <Modal
        open={finalOpen}
        onClose={() => setFinalOpen(false)}
        title="Chốt xử lý kho?"
        confirmLabel="Chốt xử lý kho"
        confirmDisabled={busy}
        onConfirm={() => {
          setFinalOpen(false);
          void run(() => finalizeAction(order.code, order.version), (d) => {
            setNotice(d.needsConfirm ? `Đã chốt. Giá chính thức ${formatVnd(d.officialVnd)}; chờ khách xác nhận.` : `Đã chốt. Giá chính thức ${formatVnd(d.officialVnd)}.`);
            setStep(4);
          });
        }}
      >
        <p>Sau khi chốt, cân nặng, kích thước và kết quả kiểm bị khóa. Chỉ admin mở lại được, kèm lý do.</p>
      </Modal>

      <Modal
        open={dispatchOpen}
        onClose={() => setDispatchOpen(false)}
        title="Đánh dấu đã gửi?"
        confirmLabel="Đã gửi"
        confirmDisabled={busy}
        onConfirm={() => {
          setDispatchOpen(false);
          void run(() => dispatchAction(order.code, order.version), () => setNotice("Đã đánh dấu đơn là Đã gửi đi."));
        }}
      >
        <p>Hãng: <strong>{carrier}</strong>. Mã vận đơn: <strong className="mono">{tracking}</strong>. Thao tác được ghi vào nhật ký.</p>
      </Modal>

      <Modal
        open={incOpen}
        onClose={() => setIncOpen(false)}
        title="Báo sự cố"
        confirmLabel="Mở sự cố"
        danger
        confirmDisabled={busy || !incReason.trim()}
        onConfirm={() => {
          setIncOpen(false);
          void run(() => openIncidentAction(order.code, incType, incReason), () => { setIncReason(""); setNotice("Đã mở sự cố. Admin sẽ xử lý."); });
        }}
      >
        <div className="stack">
          <Select label="Loại sự cố" value={incType} onChange={(e) => setIncType(e.target.value)}>
            {Object.entries(INCIDENT_TYPES).map(([k, v]) => <option key={k} value={k}>{v.vi}{v.blocking ? " (chặn gửi)" : ""}</option>)}
          </Select>
          <Textarea label="Mô tả" value={incReason} onChange={(e) => setIncReason(e.target.value)} />
        </div>
      </Modal>
    </div>
  );
}
