"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import type { ReactNode } from "react";
import { cCreateRequest, cDeclare } from "@/app/actions/c";
import { PhotoUpload } from "@/components/c/PhotoUpload";
import { Icon } from "@/components/icons/Icon";
import { Alert, Button, Card, CardBody, CardHead, Checkbox, Input, KeyValue, Select, Stepper, Textarea } from "@/components/ui";
import { intlAddressErrors, postcodeExample, postcodeLabel, stateLabel, stateOptions, needsState } from "@/lib/c/address";
import { DIAL_CODE, INTL_COUNTRY_ORDER, INTL_COUNTRY_VI, joinIntlPhone, splitIntlPhone } from "@/lib/c/countries";
import { PROHIBITED_GOODS, SPECIAL_GOODS } from "@/lib/c/goods";
import { isPlausibleVnPhone } from "@/lib/phone";
import { ITEM_UNITS, itemText } from "@/lib/c/units";
import { POLICY_PATH, POLICY_VERSION_LABEL } from "@/lib/policy";
import { VN_PROVINCES, isVnProvince } from "@/lib/vnProvinces";

// Owner decision 13/12/2026: the customer order is one 5-step flow with a progress bar, back on every step,
// every required field marked * and explained under the field when it is missing. Steps 1–2 create the order
// (it needs a link for photos); steps 3–5 are declared on the link page and sent together at the end.

export const STEPS = ["Người gửi", "Gửi đi đâu", "Hàng gửi", "Người nhận", "Xác nhận"];

export type Declared = {
  senderName: string; senderAddress: string; receiverName: string; receiverPhone: string; receiverProvince: string; receiverAddress: string;
  deliveryMode: "door" | "depot"; payer: "sender" | "receiver"; codVnd: number; parcels: number; weightKg: number; items: { name: string; qty: number; unit?: string }[]; note: string;
  sendMode: "pickup" | "dropoff"; specialGoods: string[];
  destCountry?: string; receiverCity?: string; receiverPostcode?: string; declaredValueUsd?: number | null;
};

type Kind = "domestic" | "international";
type Common = {
  kinds: { domestic: boolean; international: boolean };
  senderName: string;
  senderPhone: string;
  kind: Kind | "";
  destProvince: string;
  destCountry: string;
};
type NewProps = Common & { mode: "new"; agencies: { id: number; name: string }[] };
type LinkProps = Common & {
  mode: "link"; token: string; agencyName: string; declared: Declared | null; senderAddress: string; customerCode: string | null;
  canChangeDest: boolean; parcelsEditable: boolean; photoCount: number; quoteAccepted: boolean; startStep?: number;
};

type Wards = { name: string; wards: string[] }[];
const WARD_RE = /^(Phường|Xã|Đặc khu) /;
const POPULAR = ["US", "AU", "GB", "CA", "JP", "KR", "DE", "FR"];

/** "12 Lê Lợi, Phường Bến Thành, TP. Hồ Chí Minh" → parts; text that does not match stays in `street`. */
function splitVnAddress(text: string, withProvince: boolean) {
  const parts = text.split(",").map((s) => s.trim()).filter(Boolean);
  let province = "";
  if (withProvince && parts.length && isVnProvince(parts[parts.length - 1])) province = parts.pop()!;
  const ward = parts.length > 1 && WARD_RE.test(parts[parts.length - 1]) ? parts.pop()! : "";
  return { street: parts.join(", "), ward, province };
}
const joinParts = (...p: string[]) => p.map((s) => s.trim()).filter(Boolean).join(", ");
const num = (s: string) => Number(String(s).replace(",", ".").trim());
const int = (s: string) => Number(String(s).replace(/[.\s]/g, ""));

export function OrderWizard(props: NewProps | LinkProps) {
  const link = props.mode === "link" ? props : null;
  const router = useRouter();
  const [leaving, startLeaving] = useTransition();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [step, setStep] = useState(Math.min(Math.max(link?.startStep ?? 0, 0), 4));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [vn, setVn] = useState<Wards | null>(null);
  useEffect(() => { import("@/data/vnAdmin.json").then((m) => setVn(m.default as Wards)); }, []);

  const d = link?.declared ?? null;
  const intl0 = d?.destCountry || props.destCountry || "";
  const phone0 = splitIntlPhone(d?.receiverPhone ?? "", intl0 || "US");
  const recv0 = splitVnAddress(d && props.kind === "domestic" ? d.receiverAddress : "", false);
  const send0 = splitVnAddress(d?.senderAddress ?? link?.senderAddress ?? "", true);
  const [f, setF] = useState({
    senderName: d?.senderName || props.senderName, senderPhone: props.senderPhone,
    kind: props.kind as Kind | "", province: props.kind === "domestic" ? (d?.receiverProvince || props.destProvince) : "", country: intl0,
    agencyId: props.mode === "new" && props.agencies.length === 1 ? String(props.agencies[0].id) : "",
    parcels: d ? String(d.parcels) : "", weight: d ? String(d.weightKg) : "", note: d?.note ?? "",
    receiverName: d?.receiverName ?? "",
    receiverPhone: props.kind === "international" ? phone0.local : (d?.receiverPhone ?? ""), dial: phone0.country,
    ward: recv0.ward, street: props.kind === "international" ? (d?.receiverAddress ?? "") : recv0.street,
    state: props.kind === "international" ? (d?.receiverProvince ?? "") : "", city: d?.receiverCity ?? "", postcode: d?.receiverPostcode ?? "",
    value: d?.declaredValueUsd ? String(d.declaredValueUsd) : "",
    deliveryMode: d?.deliveryMode ?? "", payer: d?.payer ?? "", cod: d ? String(d.codVnd) : "0",
    sendMode: d?.sendMode ?? "", sProvince: send0.province, sWard: send0.ward, sStreet: send0.street,
  });
  const [items, setItems] = useState(d?.items.length ? d.items.map((i, k) => ({ name: i.name, qty: String(i.qty), unit: i.unit || "cái", photos: k < (link?.photoCount ?? 0) ? 1 : 0 })) : [{ name: "", qty: "", unit: "cái", photos: link?.photoCount ?? 0 }]);
  // shortcut: photos are stored per order, not per item, so a reopened order spreads its saved count over the first items; add c_media.item_seq when staff must know which photo is which item.
  const [special, setSpecial] = useState<string[]>(d?.specialGoods ?? []);
  const [photos, setPhotos] = useState(link?.photoCount ?? 0);
  const [agree, setAgree] = useState(false);
  const [ok, setOk] = useState(false);
  const set = (k: keyof typeof f, v: string) => { setF((cur) => ({ ...cur, [k]: v })); setErrors((e) => (e[k] ? { ...e, [k]: "" } : e)); };
  const on = (k: keyof typeof f) => (e: { target: { value: string } }) => set(k, e.target.value);
  const err = (k: string) => errors[k] || undefined;
  const intl = f.kind === "international";
  const locked = Boolean(link && !link.canChangeDest); // goods left the customer: steps 1–2 are read-only
  const wardsOf = (p: string) => vn?.find((x) => x.name === p)?.wards ?? [];

  function check(s: number): Record<string, string> {
    const e: Record<string, string> = {};
    if (s === 0) {
      if (!f.senderName.trim()) e.senderName = "Nhập họ tên của bạn.";
      if (!isPlausibleVnPhone(f.senderPhone)) e.senderPhone = "Nhập số điện thoại Việt Nam, ví dụ 0912 345 678.";
    }
    if (s === 1) {
      if (!f.kind) e.kind = "Chọn gửi trong nước hay ra nước ngoài.";
      else if (!intl && !isVnProvince(f.province)) e.province = "Chọn tỉnh/thành nhận hàng.";
      else if (intl && !f.country) e.country = "Chọn nước nhận hàng.";
      if (props.mode === "new" && props.agencies.length > 1 && !f.agencyId) e.agencyId = "Chọn điểm gửi hàng gần bạn.";
    }
    if (s === 2) {
      const p = int(f.parcels);
      if (!Number.isInteger(p) || p < 1 || p > 500) e.parcels = "Số kiện từ 1 đến 500.";
      const w = num(f.weight);
      if (!(w >= 0.01 && w < 10000)) e.weight = "Nhập cân nặng, ví dụ 2,5.";
      items.forEach((it, i) => {
        if (!it.name.trim()) e[`item${i}`] = "Nhập tên món hàng.";
        if (!(Number.isInteger(int(it.qty)) && int(it.qty) >= 1)) e[`qty${i}`] = "Số lượng từ 1.";
      });
      items.forEach((it, i) => { if (it.photos < 1) e[`photo${i}`] = "Cần 1 ảnh."; });
    }
    if (s === 3) {
      if (!f.receiverName.trim()) e.receiverName = "Nhập họ tên người nhận.";
      if (intl) {
        const t = f.receiverPhone.trim();
        if (!/^\+?[0-9 ().-]{6,24}$/.test(t) || t.replace(/\D/g, "").length < 6) e.receiverPhone = "Nhập số điện thoại người nhận.";
        const a = intlAddressErrors({ country: f.country, address: f.street, city: f.city, state: f.state, postcode: f.postcode });
        if (a.address) e.street = a.address;
        if (a.city) e.city = a.city;
        if (a.state) e.state = a.state;
        if (a.postcode) e.postcode = a.postcode;
        if (!(num(f.value) > 0 && num(f.value) <= 100000)) e.value = "Nhập tổng giá trị hàng (USD), lớn hơn 0.";
      } else {
        if (!isPlausibleVnPhone(f.receiverPhone)) e.receiverPhone = "Nhập số điện thoại Việt Nam của người nhận.";
        if (!isVnProvince(f.province)) e.province = "Chọn tỉnh/thành.";
        if (vn && !wardsOf(f.province).includes(f.ward)) e.ward = "Chọn phường/xã trong danh sách.";
        if (!f.street.trim()) e.street = "Nhập số nhà, tên đường.";
        if (!f.deliveryMode) e.deliveryMode = "Chọn cách giao.";
        if (!f.payer) e.payer = "Chọn ai trả cước.";
        if (!(Number.isInteger(int(f.cod)) && int(f.cod) >= 0)) e.cod = "Nhập số tiền, không có thì để 0.";
      }
    }
    if (s === 4) {
      if (!f.sendMode) e.sendMode = "Chọn cách gửi hàng.";
      if (!isVnProvince(f.sProvince)) e.sProvince = "Chọn tỉnh/thành.";
      if (vn && !wardsOf(f.sProvince).includes(f.sWard)) e.sWard = "Chọn phường/xã trong danh sách.";
      if (!f.sStreet.trim()) e.sStreet = "Nhập số nhà, tên đường.";
      if (!agree) e.agree = "Cần đồng ý để gửi.";
      if (!ok) e.ok = "Cần cam kết để gửi.";
    }
    return e;
  }

  function stop(e: Record<string, string>) {
    setErrors(e);
    // Move to the first field that needs fixing, so nobody hunts for what is missing.
    requestAnimationFrame(() => (document.querySelector('.wz [aria-invalid="true"]') as HTMLElement | null)?.focus());
  }

  async function next() {
    setFailure(null);
    const e = locked && step < 2 ? {} : check(step);
    if (Object.values(e).some(Boolean)) return stop(e);
    setErrors({});
    if (props.mode === "new" && step === 1) {
      setBusy(true);
      const res = await cCreateRequest({
        senderPhone: f.senderPhone, senderName: f.senderName, agencyId: Number(f.agencyId),
        dest: intl ? { kind: "international", country: f.country } : { kind: "domestic", province: f.province },
      });
      if (!res.ok) { setBusy(false); setFailure(res.error); return; }
      window.location.assign(`/k/${res.data.token}?buoc=3`); // full load: the link page takes over from step 3
      return;
    }
    if (step < 4) { setStep(step + 1); window.scrollTo({ top: 0 }); return; }
    await submit();
  }

  async function submit() {
    if (!link) return;
    // A check of every step: a step changed after it was passed (back, then forward again) must still be right.
    for (let s = 0; s < 5; s++) {
      if (locked && s < 2) continue;
      const e = check(s);
      if (Object.values(e).some(Boolean)) { setStep(s); return stop(e); }
    }
    setBusy(true);
    const res = await cDeclare(link.token, {
      senderName: f.senderName, senderAddress: joinParts(f.sStreet, f.sWard, f.sProvince),
      receiverName: f.receiverName,
      receiverPhone: intl ? joinIntlPhone(f.dial, f.receiverPhone) : f.receiverPhone,
      receiverProvince: intl ? f.state : f.province,
      receiverAddress: intl ? f.street : joinParts(f.street, f.ward),
      deliveryMode: intl ? "door" : (f.deliveryMode as "door" | "depot"), payer: intl ? "sender" : (f.payer as "sender" | "receiver"),
      codVnd: intl ? 0 : int(f.cod), parcels: int(f.parcels), weightKg: num(f.weight),
      items: items.map((i) => ({ name: i.name, qty: int(i.qty), unit: i.unit })), note: f.note, noProhibited: ok, policyAccepted: agree,
      sendMode: f.sendMode as "pickup" | "dropoff", specialGoods: special,
      ...(intl ? { destCountry: f.country, receiverCity: f.city, receiverPostcode: f.postcode, declaredValueUsd: num(f.value) } : {}),
      ...(locked ? {} : { senderPhone: f.senderPhone, routeKind: f.kind as Kind }),
    });
    if (!res.ok) { setBusy(false); setFailure(res.error); return; }
    startLeaving(() => router.replace(`/k/${encodeURIComponent(link.token)}?xong=${d ? "sua" : "1"}`));
  }

  const back = () => { setErrors({}); setFailure(null); setStep(step - 1); window.scrollTo({ top: 0 }); };
  const canJump = (i: number) => i < step && !(props.mode === "new" && i > 1);
  const nErr = Object.values(errors).filter(Boolean).length;

  return (
    <div className="wz">
      <div className="wz-side"><Stepper steps={STEPS} current={step} onStepClick={(i) => canJump(i) && (setErrors({}), setStep(i))} /></div>
      <div className="wz-main">
      <div className="wz-head">
        <h2 className="wz-step-title">Bước {step + 1}/5: {STEPS[step]}</h2>
      </div>
      {failure ? <Alert tone="danger">{failure}</Alert> : null}
      {nErr ? <Alert tone="danger" title={`Còn ${nErr} chỗ cần điền`}>Xem dòng chữ đỏ dưới từng ô.</Alert> : null}
      {link?.quoteAccepted ? <Alert tone="warning" title="Báo giá đã chốt">Nếu sửa và lưu, báo giá đã chốt sẽ bị hủy; đại lý báo giá lại và bạn đồng ý lại.</Alert> : null}
      {locked && step < 2 ? <Alert tone="info">Hàng đã rời tay bạn nên không đổi được số điện thoại hay nơi nhận. Cần đổi, liên hệ đại lý.</Alert> : null}

      {step === 0 ? (
        <Card><CardBody><div className="grid-2">
          <Input label="Họ tên người gửi" required value={f.senderName} onChange={on("senderName")} error={err("senderName")} autoComplete="name" disabled={locked} />
          <Input label="SĐT người gửi" required inputMode="tel" autoComplete="tel" value={f.senderPhone} onChange={on("senderPhone")} error={err("senderPhone")} disabled={locked} />
        </div></CardBody></Card>
      ) : null}

      {step === 1 ? (
        <Card><CardBody><div className="stack">
          <div className="stack-sm">
            <span className="field-label">Bạn gửi hàng đi đâu?<span className="req" aria-hidden="true">*</span></span>
            <div className="pick-grid" role="radiogroup" aria-label="Bạn gửi hàng đi đâu?">
              {props.kinds.domestic || f.kind === "domestic" ? (
                <Pick checked={f.kind === "domestic"} invalid={Boolean(err("kind"))} disabled={locked} icon="truck" title="Trong nước" onClick={() => set("kind", "domestic")} />
              ) : null}
              {props.kinds.international || f.kind === "international" ? (
                <Pick checked={intl} invalid={Boolean(err("kind"))} disabled={locked} icon="plane" title="Quốc tế" onClick={() => set("kind", "international")} />
              ) : null}
            </div>
            {err("kind") ? <FieldError>{err("kind")}</FieldError> : null}
          </div>
          {f.kind === "domestic" ? (
            <Select label="Tỉnh/thành nhận hàng" required value={f.province} onChange={(e) => { set("province", e.target.value); set("ward", ""); }} error={err("province")} disabled={locked}>
              <option value="">Chọn tỉnh/thành</option>
              {VN_PROVINCES.map((p) => <option key={p} value={p}>{p}</option>)}
            </Select>
          ) : null}
          {intl ? (
            <div className="flag-grid" role="group" aria-label="Nước hay gửi">
              {POPULAR.map((c) => (
                <button key={c} type="button" className="flag-pick" aria-pressed={f.country === c} disabled={locked} onClick={() => { set("country", c); set("dial", c); set("state", ""); }}>
                  <Flag code={c} />{INTL_COUNTRY_VI[c]}
                </button>
              ))}
            </div>
          ) : null}
          {intl ? (
            <Select label="Nước nhận hàng" required value={f.country} onChange={(e) => { set("country", e.target.value); set("dial", e.target.value); set("state", ""); }} error={err("country")} disabled={locked}>
              <option value="">Chọn nước</option>
              {INTL_COUNTRY_ORDER.map((c) => <option key={c} value={c}>{INTL_COUNTRY_VI[c]}</option>)}
            </Select>
          ) : null}
          {props.mode === "new" && props.agencies.length > 1 ? (
            <Select label="Gửi tại điểm nào" required value={f.agencyId} onChange={on("agencyId")} error={err("agencyId")}>
              <option value="">Chọn điểm gửi</option>
              {props.agencies.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </Select>
          ) : link ? <p className="small muted">Điểm gửi: <strong>{link.agencyName}</strong></p> : null}
        </div></CardBody></Card>
      ) : null}

      {step === 2 && link ? (
        <>
          <Card>
            <CardHead title="Hàng gửi" icon="box" as="h3" />
            <CardBody><div className="stack">
              <div className="grid-2">
                <Input label="Số kiện" required inputMode="numeric" placeholder="Ví dụ: 2" value={f.parcels} onChange={on("parcels")} error={err("parcels")} disabled={!link.parcelsEditable} hint={link.parcelsEditable ? undefined : "Tài xế đã nhận hàng, không đổi được."} />
                <Input label="Tổng cân nặng tự cân (kg)" required inputMode="decimal" placeholder="Ví dụ: 2,5" value={f.weight} onChange={on("weight")} error={err("weight")} />
              </div>
              {items.map((it, i) => {
                const setItem = (k: "name" | "qty" | "unit", v: string) => { setItems(items.map((x, j) => (j === i ? { ...x, [k]: v } : x))); setErrors((er) => ({ ...er, [`item${i}`]: "", [`qty${i}`]: "" })); };
                return (
                  <div key={i} className="item-row">
                    <Input label={`Món ${i + 1}`} aria-label={`Món ${i + 1}: tên hàng`} required placeholder="Ví dụ: Táo" value={it.name} error={err(`item${i}`)} onChange={(e) => setItem("name", e.target.value)} />
                    <Input label="Số lượng" aria-label={`Số lượng món ${i + 1}`} required inputMode="numeric" placeholder="2" value={it.qty} error={err(`qty${i}`)} onChange={(e) => setItem("qty", e.target.value)} />
                    <Select label="Đơn vị" aria-label={`Đơn vị món ${i + 1}`} value={it.unit} onChange={(e) => setItem("unit", e.target.value)}>
                      {ITEM_UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
                    </Select>
                    <div className="item-photo">
                      <PhotoUpload url={`/api/c-media?token=${encodeURIComponent(link.token)}&purpose=declare`} label={it.photos ? `Ảnh (${it.photos})` : "Chụp ảnh *"} testId={i === 0 ? "declare-photo" : `declare-photo-${i}`} onUploaded={() => { setPhotos((n) => n + 1); setItems((cur) => cur.map((x, j) => (j === i ? { ...x, photos: x.photos + 1 } : x))); setErrors((er) => ({ ...er, [`photo${i}`]: "" })); }} />
                      {err(`photo${i}`) ? <FieldError>{err(`photo${i}`)}</FieldError> : null}
                    </div>
                  </div>
                );
              })}
              <div className="row-wrap">
                <Button variant="secondary" size="sm" icon="plus" onClick={() => setItems([...items, { name: "", qty: "", unit: "cái", photos: 0 }])}>Thêm món</Button>
                {items.length > 1 ? <Button variant="ghost" size="sm" icon="minus" onClick={() => setItems(items.slice(0, -1))}>Bớt món cuối</Button> : null}
              </div>
              <Textarea label="Ghi chú, giấy tờ kèm theo" value={f.note} onChange={on("note")} />
            </div></CardBody>
          </Card>
          <Card>
            <CardHead title="Hàng không nhận gửi" icon="x-circle" as="h3" />
            <CardBody><div className="stack-sm" data-testid="goods-rules">
              
              <ul className="no-goods">{PROHIBITED_GOODS.map((g) => <li key={g}><Icon name="x" size={16} />{g}</li>)}</ul>
            </div></CardBody>
          </Card>
          <Card>
            <CardHead title="Hàng của bạn có loại nào dưới đây không?" icon="info" as="h3" />
            <CardBody><div className="stack-sm">
              {SPECIAL_GOODS.map((g) => (
                <div key={g.key} className="stack-sm">
                  <Checkbox checked={special.includes(g.key)} onChange={() => setSpecial((c) => (c.includes(g.key) ? c.filter((x) => x !== g.key) : [...c, g.key]))}>{g.label}</Checkbox>
                  {special.includes(g.key) ? (
                    <div className="pack-tip"><Icon name="clipboard" size={18} /><span><strong>Cách đóng gói:</strong> {g.rule}</span></div>
                  ) : null}
                </div>
              ))}
              {special.length ? <p className="tiny muted">Nhân viên sẽ mở kiểm tra những loại này trước khi niêm phong thùng.</p> : null}
            </div></CardBody>
          </Card>
        </>
      ) : null}

      {step === 3 && link ? (
        <Card><CardBody>
          {intl ? (
            <div className="grid-2" data-testid="intl-receiver">
              <Input label="Họ tên người nhận" required value={f.receiverName} onChange={on("receiverName")} error={err("receiverName")} hint="Viết không dấu." />
              <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 9.5rem) minmax(0, 1fr)", gap: 8 }}>
                <Select label="Mã nước" value={f.dial} onChange={on("dial")}>
                  {INTL_COUNTRY_ORDER.map((c) => <option key={c} value={c}>+{DIAL_CODE[c]} {INTL_COUNTRY_VI[c]}</option>)}
                </Select>
                <Input label="SĐT người nhận" required inputMode="tel" placeholder="408 555 0100" value={f.receiverPhone} onChange={on("receiverPhone")} error={err("receiverPhone")} />
              </div>
              <Input label="Số nhà, tên đường" required value={f.street} onChange={on("street")} error={err("street")} hint={`Nước nhận: ${INTL_COUNTRY_VI[f.country] ?? ""} (đổi ở bước 2)`} />
              <Input label="Thành phố" required value={f.city} onChange={on("city")} error={err("city")} />
              {stateOptions(f.country).length ? (
                <Select label={stateLabel(f.country)} required={needsState(f.country)} value={f.state} onChange={on("state")} error={err("state")}>
                  <option value="">Chọn {stateLabel(f.country).toLowerCase()}</option>
                  {stateOptions(f.country).map(([k, n]) => <option key={k} value={k}>{n === k ? n : `${n} (${k})`}</option>)}
                </Select>
              ) : null}
              <Input label={postcodeLabel(f.country)} required value={f.postcode} onChange={on("postcode")} error={err("postcode")} placeholder={postcodeExample(f.country) ? `Ví dụ: ${postcodeExample(f.country)}` : undefined} autoCapitalize="characters" />
              <Input label="Tổng giá trị hàng (USD)" required inputMode="decimal" placeholder="Ví dụ: 120" value={f.value} onChange={on("value")} error={err("value")} hint="Để khai hải quan. Khai thấp hơn thực tế có thể bị giữ hàng." />
            </div>
          ) : (
            <div className="stack">
              <div className="grid-2">
                <Input label="Họ tên người nhận" required value={f.receiverName} onChange={on("receiverName")} error={err("receiverName")} />
                <Input label="SĐT người nhận" required inputMode="tel" value={f.receiverPhone} onChange={on("receiverPhone")} error={err("receiverPhone")} />
              </div>
              <VnAddress who="nhận" province={f.province} ward={f.ward} street={f.street} wards={wardsOf(f.province)} errors={{ province: err("province"), ward: err("ward"), street: err("street") }}
                onProvince={(v) => { set("province", v); set("ward", ""); }} onWard={(v) => set("ward", v)} onStreet={(v) => set("street", v)} provinceLocked={locked} />
              <div className="stack-sm">
                <span className="field-label">Giao thế nào<span className="req" aria-hidden="true">*</span></span>
                <div className="pick-grid" role="radiogroup" aria-label="Giao thế nào">
                  <Pick checked={f.deliveryMode === "door"} invalid={Boolean(err("deliveryMode"))} icon="home" title="Giao tận nơi" onClick={() => set("deliveryMode", "door")} />
                  <Pick checked={f.deliveryMode === "depot"} invalid={Boolean(err("deliveryMode"))} icon="warehouse" title="Ra bãi lấy" onClick={() => set("deliveryMode", "depot")} />
                </div>
                {err("deliveryMode") ? <FieldError>{err("deliveryMode")}</FieldError> : null}
              </div>
              <div className="grid-2">
                <Select label="Ai trả cước" required value={f.payer} onChange={on("payer")} error={err("payer")}>
                  <option value="">Chọn người trả</option>
                  <option value="sender">Người gửi trả</option>
                  <option value="receiver">Người nhận trả</option>
                </Select>
                <Input label="Tiền thu hộ (VND, 0 nếu không)" inputMode="numeric" value={f.cod} onChange={on("cod")} error={err("cod")} hint="Tiền tài xế thu của người nhận để trả lại bạn." />
              </div>
            </div>
          )}
        </CardBody></Card>
      ) : null}

      {step === 4 && link ? (
        <>
          <Card><CardBody><div className="stack">
            <div className="stack-sm">
              <span className="field-label">Giao hàng cho đại lý thế nào<span className="req" aria-hidden="true">*</span></span>
              <div className="pick-grid" role="radiogroup" aria-label="Giao hàng cho đại lý thế nào">
                <Pick checked={f.sendMode === "pickup"} invalid={Boolean(err("sendMode"))} icon="truck" title="Xe tới lấy" onClick={() => set("sendMode", "pickup")} />
                <Pick checked={f.sendMode === "dropoff"} invalid={Boolean(err("sendMode"))} icon="warehouse" title="Tự mang tới" sub={`Mang tới ${link.agencyName}`} onClick={() => set("sendMode", "dropoff")} />
              </div>
              {err("sendMode") ? <FieldError>{err("sendMode")}</FieldError> : null}
            </div>
            <VnAddress who={f.sendMode === "dropoff" ? "người gửi" : "lấy hàng"} province={f.sProvince} ward={f.sWard} street={f.sStreet} wards={wardsOf(f.sProvince)} errors={{ province: err("sProvince"), ward: err("sWard"), street: err("sStreet") }}
              onProvince={(v) => { set("sProvince", v); set("sWard", ""); }} onWard={(v) => set("sWard", v)} onStreet={(v) => set("sStreet", v)} />
            {link.customerCode && !d && f.sStreet ? <p className="tiny muted">Đã điền sẵn địa chỉ đã lưu của mã khách <span className="mono">{link.customerCode}</span>.</p> : null}
          </div></CardBody></Card>
          <Card>
            <CardHead title="Xem lại trước khi gửi" icon="check-circle" as="h3" />
            <CardBody><div className="stack wz-review">
              <Review title="Người gửi" onEdit={() => setStep(0)} rows={[["Họ tên", f.senderName], ["SĐT", f.senderPhone]]} />
              <Review title="Gửi đi đâu" onEdit={() => setStep(1)} rows={[["Nơi nhận", intl ? `${INTL_COUNTRY_VI[f.country] ?? ""}` : f.province], ["Điểm gửi", link.agencyName]]} />
              <Review title="Hàng gửi" onEdit={() => setStep(2)} rows={[["Số kiện", f.parcels], ["Cân nặng", `${f.weight} kg`], ["Món hàng", items.map((i) => itemText({ name: i.name, qty: int(i.qty), unit: i.unit })).join("; ")], ["Ảnh", `${photos} ảnh`]]} />
              <Review title="Người nhận" onEdit={() => setStep(3)} rows={[["Họ tên", f.receiverName], ["SĐT", intl ? joinIntlPhone(f.dial, f.receiverPhone) : f.receiverPhone], ["Địa chỉ", intl ? joinParts(f.street, f.city, f.state, f.postcode) : joinParts(f.street, f.ward, f.province)]]} />
            </div></CardBody>
          </Card>
          <div className="stack-sm">
            <Checkbox checked={agree} onChange={(e) => { setAgree(e.target.checked); setErrors((er) => ({ ...er, agree: "" })); }}>
              Tôi đồng ý với <Link href={POLICY_PATH} target="_blank">chính sách xử lý dữ liệu cá nhân</Link> ({POLICY_VERSION_LABEL}). <span className="req" aria-hidden="true">*</span>
            </Checkbox>
            {err("agree") ? <FieldError>{err("agree")}</FieldError> : null}
            <Checkbox checked={ok} onChange={(e) => { setOk(e.target.checked); setErrors((er) => ({ ...er, ok: "" })); }}>Tôi cam kết không gửi hàng cấm và thông tin khai là đúng. <span className="req" aria-hidden="true">*</span></Checkbox>
            {err("ok") ? <FieldError>{err("ok")}</FieldError> : null}
          </div>
        </>
      ) : null}

      <div className="wz-nav">
        {step > 0 ? <Button variant="secondary" size="lg" icon="arrow-left" onClick={back} disabled={busy || leaving}>Quay lại</Button> : <span />}
        <span className="wz-nav-spacer" />
        <Button size="lg" icon={step === 4 ? "check" : "arrow-right"} loading={busy || leaving} onClick={next}>
          {step === 4 ? (d ? "Lưu thay đổi" : "Gửi khai báo") : "Tiếp tục"}
        </Button>
      </div>
      </div>
    </div>
  );
}

function Pick({ checked, invalid, disabled, icon, title, sub, onClick }: { checked: boolean; invalid?: boolean; disabled?: boolean; icon: Parameters<typeof Icon>[0]["name"]; title: string; sub?: string; onClick: () => void }) {
  return (
    <button type="button" role="radio" className="pick-card" aria-label={sub ? `${title}: ${sub}` : title} aria-checked={checked} aria-invalid={invalid || undefined} disabled={disabled} onClick={onClick}>
      <span className="pick-icon"><Icon name={icon} size={20} /></span>
      <span><span className="pick-title">{title}</span>{sub ? <span className="pick-sub">{sub}</span> : null}</span>
    </button>
  );
}

/** Flag as an image: Windows shows flag emoji as two letters. SVGs from country-flag-icons (MIT), public/flags. */
function Flag({ code }: { code: string }) {
  // eslint-disable-next-line @next/next/no-img-element -- 1 KB static SVG, no optimisation needed
  return <img className="flag-img" src={`/flags/${code}.svg`} alt="" width={30} height={20} />;
}

function FieldError({ children }: { children: ReactNode }) {
  return <span className="field-error" role="alert"><Icon name="alert" size={16} />{children}</span>;
}

function Review({ title, rows, onEdit }: { title: string; rows: [string, string][]; onEdit: () => void }) {
  return (
    <div className="stack-sm">
      <div className="wz-review-head"><strong>{title}</strong><Button variant="ghost" size="sm" icon="edit" onClick={onEdit}>Sửa {title.toLowerCase()}</Button></div>
      <KeyValue rows={rows} />
    </div>
  );
}

/** Province → ward/commune (from the official list, typed to search) → house number and street. */
function VnAddress({ who, province, ward, street, wards, errors, onProvince, onWard, onStreet, provinceLocked }: {
  who: string; province: string; ward: string; street: string; wards: string[]; errors: { province?: string; ward?: string; street?: string };
  onProvince: (v: string) => void; onWard: (v: string) => void; onStreet: (v: string) => void; provinceLocked?: boolean;
}) {
  const listId = `wards-${who.replace(/\s/g, "-")}`;
  return (
    <div className="grid-2">
      <Select label={`Tỉnh/thành ${who}`} required value={province} onChange={(e) => onProvince(e.target.value)} error={errors.province} disabled={provinceLocked}>
        <option value="">Chọn tỉnh/thành</option>
        {VN_PROVINCES.map((p) => <option key={p} value={p}>{p}</option>)}
      </Select>
      <div>
        <Input label={`Phường/xã ${who}`} required list={listId} value={ward} onChange={(e) => onWard(e.target.value)} error={errors.ward} disabled={!province}
          placeholder={province ? "Gõ để tìm, ví dụ: Bến Thành" : "Chọn tỉnh/thành trước"} autoComplete="off" />
        <datalist id={listId}>{wards.map((w) => <option key={w} value={w} />)}</datalist>
      </div>
      <Input label={`Số nhà, tên đường (${who})`} required value={street} onChange={(e) => onStreet(e.target.value)} error={errors.street} placeholder="Ví dụ: 12 Lê Lợi" className="grid-span-2" />
    </div>
  );
}
