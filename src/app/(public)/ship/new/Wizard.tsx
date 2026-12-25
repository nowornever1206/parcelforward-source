"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { createOrderAction } from "@/app/actions/customer";
import { Icon } from "@/components/icons/Icon";
import {
  Alert, Button, Card, CardBody, CardHead, Checkbox, Input, KeyValue, NumberStepper, SampleNotice, Select, Stepper,
} from "@/components/ui";
import { useLang } from "@/lib/i18n/LanguageProvider";
import { formatKg, formatVnd } from "@/lib/format";
import { isPlausibleEmail, isPlausibleIntlPhone, isPlausibleVnPhone } from "@/lib/phone";
import { computeQuote, type PricingConfig } from "@/lib/pricing";

type CountryOption = { code: string; nameVi: string; nameEn: string; pricing: PricingConfig | null };
type CategoryOption = { id: number; nameVi: string; nameEn: string };
type ParcelForm = { weight: string; l: string; w: string; h: string };
type ItemForm = { id: number; name: string; category: string; qty: string; value: string };
type Person = { name: string; phone: string; email: string; address: string; postal: string };
type Errors = Record<string, string>;

const emptyParcel = (): ParcelForm => ({ weight: "", l: "", w: "", h: "" });
const emptyPerson = (): Person => ({ name: "", phone: "", email: "", address: "", postal: "" });
const num = (s: string) => Number(s.replace(",", ".").trim());
const positive = (s: string) => s.trim() !== "" && Number.isFinite(num(s)) && num(s) > 0;
const wholeNumber = (s: string) => s.trim() !== "" && Number.isInteger(num(s)) && num(s) >= 0;

// The live estimate uses the same pricing function and rates as the server. The server prices the
// order again when it is created, so the browser never sets its own price.
export function Wizard({ countries, categories, pricingIsSample }: { countries: CountryOption[]; categories: CategoryOption[]; pricingIsSample: boolean }) {
  const { t, lang } = useLang();
  const router = useRouter();
  const [step, setStep] = useState(0);
  const [country, setCountry] = useState("");
  const [parcels, setParcels] = useState<ParcelForm[]>([emptyParcel()]);
  const [items, setItems] = useState<ItemForm[]>([{ id: 1, name: "", category: "", qty: "1", value: "" }]);
  const [nextId, setNextId] = useState(2);
  const [sender, setSender] = useState<Person>(emptyPerson());
  const [recipient, setRecipient] = useState<Person>(emptyPerson());
  const [terms, setTerms] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const chosenCountry = countries.find((c) => c.code === country);
  const quote = (() => {
    if (!chosenCountry?.pricing) return null;
    const valid = parcels
      .filter((p) => positive(p.weight) && positive(p.l) && positive(p.w) && positive(p.h))
      .map((p) => ({ actualKg: num(p.weight), lengthCm: num(p.l), widthCm: num(p.w), heightCm: num(p.h) }));
    if (valid.length === 0) return null;
    const r = computeQuote(valid, chosenCountry.pricing);
    return r.ok ? r.quote : null;
  })();

  function setParcelCount(n: number) {
    setParcels((prev) => (n > prev.length ? [...prev, ...Array.from({ length: n - prev.length }, emptyParcel)] : prev.slice(0, n)));
  }

  function validateStep(s: number): Errors {
    const e: Errors = {};
    if (s === 0) {
      if (!country) e.country = t("w.required");
      else if (chosenCountry && !chosenCountry.pricing) e.country = t("w.noRate");
      parcels.forEach((p, i) => {
        if (!positive(p.weight)) e[`p${i}w`] = t("w.positive");
        if (!positive(p.l)) e[`p${i}l`] = t("w.positive");
        if (!positive(p.w)) e[`p${i}x`] = t("w.positive");
        if (!positive(p.h)) e[`p${i}h`] = t("w.positive");
      });
      items.forEach((it) => {
        if (!it.name.trim()) e[`i${it.id}n`] = t("w.required");
        if (!it.category) e[`i${it.id}c`] = t("w.required");
        if (!wholeNumber(it.qty) || num(it.qty) < 1) e[`i${it.id}q`] = t("w.positive");
        if (!wholeNumber(it.value)) e[`i${it.id}v`] = t("w.required");
      });
    }
    if (s === 1) {
      (["s", "r"] as const).forEach((k) => {
        const p = k === "s" ? sender : recipient;
        if (!p.name.trim()) e[`${k}name`] = t("w.required");
        if (!(k === "s" ? isPlausibleVnPhone(p.phone) : isPlausibleIntlPhone(p.phone))) e[`${k}phone`] = t("w.required");
        if (!isPlausibleEmail(p.email)) e[`${k}email`] = t("w.required");
        if (!p.address.trim()) e[`${k}address`] = t("w.required");
      });
      if (!recipient.postal.trim()) e.rpostal = t("w.required");
    }
    if (s === 2 && !terms) e.terms = t("w.termsErr");
    return e;
  }

  async function next() {
    const e = validateStep(step);
    setErrors(e);
    if (Object.keys(e).length > 0) return;
    if (step < 2) {
      setStep(step + 1);
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    setSending(true);
    setFailure(null);
    const res = await createOrderAction({
      countryCode: country,
      parcels: parcels.map((p) => ({ kg: num(p.weight), l: num(p.l), w: num(p.w), h: num(p.h) })),
      items: items.map((it) => ({ name: it.name.trim(), categoryId: Number(it.category), qty: num(it.qty), declaredValueVnd: num(it.value) })),
      sender: { name: sender.name, phone: sender.phone, email: sender.email, address: sender.address },
      recipient: { name: recipient.name, phone: recipient.phone, email: recipient.email, address: recipient.address, postal: recipient.postal },
      acceptedTerms: terms,
    });
    if (!res.ok) {
      setSending(false);
      setFailure(res.error);
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    router.push(`/ship/done/${res.data.code}`);
  }

  function back() {
    setErrors({});
    setStep(Math.max(0, step - 1));
  }

  const patchParcel = (i: number, patch: Partial<ParcelForm>) => setParcels((prev) => prev.map((p, idx) => (idx === i ? { ...p, ...patch } : p)));
  const patchItem = (id: number, patch: Partial<ItemForm>) => setItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...patch } : it)));
  const nameOf = (c: { nameVi: string; nameEn: string }) => (lang === "vi" ? c.nameVi : c.nameEn);
  const categoryName = (id: string) => {
    const c = categories.find((x) => String(x.id) === id);
    return c ? nameOf(c) : "";
  };

  const stepLabels = [t("w.s1"), t("w.s2"), t("w.s3")];
  const nextLabel = step === 2 ? t("w.submit") : t("w.next");

  return (
    <div className="pub-wrap">
      <div className="spread" style={{ flexWrap: "wrap", marginBottom: 16 }}>
        <h1>{t("w.title")}</h1>
        <span className="small muted">{t("w.step")} {step + 1} {t("w.of")} 3</span>
      </div>
      {failure ? <div style={{ marginBottom: 16 }}><Alert tone="danger">{failure}</Alert></div> : null}
      {countries.length === 0 ? <div style={{ marginBottom: 16 }}><Alert tone="warning">{t("w.noCountries")}</Alert></div> : null}
      <div className="card card-pad" style={{ marginBottom: 20 }}>
        <Stepper steps={stepLabels} current={step} onStepClick={(i) => { if (i < step) setStep(i); }} />
      </div>

      <div className="wizard">
        <div className="stack-lg">
          {step === 0 ? (
            <>
              <Card>
                <CardHead title={t("w.country")} icon="globe" as="h2" />
                <CardBody>
                  <Select label={t("w.country")} value={country} onChange={(e) => setCountry(e.target.value)} error={errors.country} required large>
                    <option value="">{t("w.countryPh")}</option>
                    {countries.map((c) => <option key={c.code} value={c.code}>{nameOf(c)}</option>)}
                  </Select>
                </CardBody>
              </Card>

              <Card>
                <CardHead title={t("w.parcelCount")} icon="box" as="h2" action={<NumberStepper label={t("w.parcelCount")} value={parcels.length} onChange={setParcelCount} min={1} max={20} />} />
                <CardBody>
                  <div className="stack">
                    {parcels.map((p, i) => (
                      <fieldset key={i} className="group">
                        <legend>{t("w.parcel")} {i + 1}</legend>
                        <div className="grid-4 parcel-grid">
                          <Input label={t("w.weight")} affix="kg" inputMode="decimal" value={p.weight} onChange={(e) => patchParcel(i, { weight: e.target.value })} error={errors[`p${i}w`]} required />
                          <Input label={t("w.len")} affix="cm" inputMode="decimal" value={p.l} onChange={(e) => patchParcel(i, { l: e.target.value })} error={errors[`p${i}l`]} required />
                          <Input label={t("w.wid")} affix="cm" inputMode="decimal" value={p.w} onChange={(e) => patchParcel(i, { w: e.target.value })} error={errors[`p${i}x`]} required />
                          <Input label={t("w.hei")} affix="cm" inputMode="decimal" value={p.h} onChange={(e) => patchParcel(i, { h: e.target.value })} error={errors[`p${i}h`]} required />
                        </div>
                      </fieldset>
                    ))}
                  </div>
                </CardBody>
              </Card>

              <Card>
                <CardHead title={t("w.itemsTitle")} icon="list" as="h2" />
                <CardBody>
                  <div className="stack">
                    {items.map((it, idx) => (
                      <fieldset key={it.id} className="group">
                        <legend>{idx + 1}</legend>
                        <div className="grid-2">
                          <Input label={t("w.itemName")} value={it.name} onChange={(e) => patchItem(it.id, { name: e.target.value })} error={errors[`i${it.id}n`]} required />
                          <Select label={t("w.category")} value={it.category} onChange={(e) => patchItem(it.id, { category: e.target.value })} error={errors[`i${it.id}c`]} required>
                            <option value="">{t("w.categoryPh")}</option>
                            {categories.map((c) => <option key={c.id} value={String(c.id)}>{nameOf(c)}</option>)}
                          </Select>
                          <Input label={t("w.qty")} inputMode="numeric" value={it.qty} onChange={(e) => patchItem(it.id, { qty: e.target.value })} error={errors[`i${it.id}q`]} required />
                          <Input label={t("w.value")} inputMode="numeric" affix="₫" value={it.value} onChange={(e) => patchItem(it.id, { value: e.target.value })} error={errors[`i${it.id}v`]} required />
                        </div>
                        {items.length > 1 ? (
                          <Button variant="ghost" size="sm" icon="trash" onClick={() => setItems((prev) => prev.filter((x) => x.id !== it.id))}>{t("w.removeItem")}</Button>
                        ) : null}
                      </fieldset>
                    ))}
                    <Button
                      variant="secondary"
                      icon="plus"
                      onClick={() => {
                        setItems((prev) => [...prev, { id: nextId, name: "", category: "", qty: "1", value: "" }]);
                        setNextId(nextId + 1);
                      }}
                    >
                      {t("w.addItem")}
                    </Button>
                  </div>
                </CardBody>
              </Card>
              <Alert tone="info">{t("w.prohibited")}</Alert>
            </>
          ) : null}

          {step === 1 ? (
            <>
              <PersonCard title={t("w.sender")} p={sender} setP={setSender} errors={errors} prefix="s" t={t} showPostal={false} phoneHint />
              <PersonCard title={t("w.recipient")} p={recipient} setP={setRecipient} errors={errors} prefix="r" t={t} showPostal />
              <Alert tone="info">{t("w.customs")}</Alert>
            </>
          ) : null}

          {step === 2 ? (
            <>
              <Card>
                <CardHead title={t("w.review")} icon="clipboard" as="h2" />
                <CardBody>
                  <div className="stack">
                    <ReviewBlock title={t("w.s1")} onEdit={() => setStep(0)} editLabel={t("w.edit")}>
                      <KeyValue
                        rows={[
                          [t("w.country"), chosenCountry ? nameOf(chosenCountry) : "—"],
                          [t("w.parcelCount"), String(parcels.length)],
                          [t("w.billable"), quote ? formatKg(quote.billableKg) : "—"],
                          [t("w.itemsTitle"), items.map((i) => `${i.name} × ${i.qty} (${categoryName(i.category)})`).join(", ")],
                        ]}
                      />
                    </ReviewBlock>
                    <ReviewBlock title={t("w.sender")} onEdit={() => setStep(1)} editLabel={t("w.edit")}>
                      <KeyValue rows={[[t("w.name"), sender.name], [t("w.phone"), sender.phone], [t("w.email"), sender.email], [t("w.address"), sender.address]]} />
                    </ReviewBlock>
                    <ReviewBlock title={t("w.recipient")} onEdit={() => setStep(1)} editLabel={t("w.edit")}>
                      <KeyValue rows={[[t("w.name"), recipient.name], [t("w.phone"), recipient.phone], [t("w.email"), recipient.email], [t("w.address"), `${recipient.address} ${recipient.postal}`]]} />
                    </ReviewBlock>
                  </div>
                </CardBody>
              </Card>
              <Alert tone="info">{t("w.prohibited")}</Alert>
              <div>
                <Checkbox checked={terms} onChange={(e) => setTerms(e.target.checked)}>{t("w.terms")}</Checkbox>
                {errors.terms ? (
                  <p className="field-error" role="alert" style={{ marginTop: 6 }}>
                    <Icon name="alert" size={16} /> {errors.terms}
                  </p>
                ) : null}
              </div>
            </>
          ) : null}

          <div className="wizard-actions">
            {step > 0 ? <Button variant="outline" size="lg" icon="arrow-left" onClick={back}>{t("w.back")}</Button> : <span />}
            <Button size="lg" iconRight={step === 2 ? "check" : "arrow-right"} loading={sending} onClick={next}>{nextLabel}</Button>
          </div>
        </div>

        <aside className="quote-panel" aria-label={t("w.quote")}>
          <Card>
            <CardHead title={t("w.quote")} icon="tag" as="h2" action={pricingIsSample ? <SampleNotice>{lang === "vi" ? "Giá mẫu" : "Sample rates"}</SampleNotice> : undefined} />
            <CardBody>
              {quote ? (
                <div className="stack">
                  <KeyValue
                    rows={[
                      [t("w.billable"), <span key="b" className="num strong">{formatKg(quote.billableKg)}</span>],
                      [t("w.rate"), <span key="r" className="num">{formatVnd(quote.perKgVnd)}</span>],
                      ...(quote.minApplied ? ([[t("w.minPrice"), <span key="m" className="num">{formatVnd(quote.minPriceVnd)}</span>]] as [string, React.ReactNode][]) : []),
                      [t("w.surcharge"), <span key="s" className="muted">{t("w.surchargeNone")}</span>],
                      [t("w.packaging"), <span key="p" className="num">{formatVnd(quote.packagingFeeVnd)}</span>],
                    ]}
                  />
                  <div className="quote-total">
                    <span>{t("w.total")}</span>
                    <strong className="num" data-testid="quote-total">{formatVnd(quote.totalVnd)}</strong>
                  </div>
                  <p className="tiny muted">{t("w.quoteNote")}</p>
                  {pricingIsSample ? <p className="tiny muted">{t("w.sample")}</p> : null}
                </div>
              ) : (
                <p className="small muted">{chosenCountry && !chosenCountry.pricing ? t("w.noRate") : t("w.quoteEmpty")}</p>
              )}
            </CardBody>
          </Card>
        </aside>
      </div>

      <div className="wizard-bar">
        <div>
          <div className="tiny muted">{t("w.total")}</div>
          <strong className="num">{quote ? formatVnd(quote.totalVnd) : "—"}</strong>
        </div>
        <Button iconRight={step === 2 ? "check" : "arrow-right"} loading={sending} onClick={next}>{nextLabel}</Button>
      </div>
    </div>
  );
}

function PersonCard({
  title, p, setP, errors, prefix, t, showPostal, phoneHint,
}: {
  title: string;
  p: Person;
  setP: (p: Person) => void;
  errors: Errors;
  prefix: "s" | "r";
  t: (k: "w.name" | "w.phone" | "w.phoneHint" | "w.email" | "w.address" | "w.postal") => string;
  showPostal: boolean;
  phoneHint?: boolean;
}) {
  return (
    <Card>
      <CardHead title={title} icon={prefix === "s" ? "user" : "map-pin"} as="h2" />
      <CardBody>
        <div className="grid-2">
          <Input label={t("w.name")} value={p.name} onChange={(e) => setP({ ...p, name: e.target.value })} error={errors[`${prefix}name`]} autoComplete="name" required />
          <Input label={t("w.phone")} hint={phoneHint ? t("w.phoneHint") : undefined} inputMode="tel" value={p.phone} onChange={(e) => setP({ ...p, phone: e.target.value })} error={errors[`${prefix}phone`]} autoComplete="tel" required />
          <Input label={t("w.email")} type="email" inputMode="email" value={p.email} onChange={(e) => setP({ ...p, email: e.target.value })} error={errors[`${prefix}email`]} autoComplete="email" required />
          {showPostal ? <Input label={t("w.postal")} value={p.postal} onChange={(e) => setP({ ...p, postal: e.target.value })} error={errors.rpostal} required /> : <span />}
        </div>
        <div style={{ marginTop: 16 }}>
          <Input label={t("w.address")} value={p.address} onChange={(e) => setP({ ...p, address: e.target.value })} error={errors[`${prefix}address`]} autoComplete="street-address" required />
        </div>
      </CardBody>
    </Card>
  );
}

function ReviewBlock({ title, onEdit, editLabel, children }: { title: string; onEdit: () => void; editLabel: string; children: React.ReactNode }) {
  return (
    <div className="review">
      <div className="spread">
        <h3>{title}</h3>
        <Button variant="ghost" size="sm" icon="edit" onClick={onEdit}>{editLabel}</Button>
      </div>
      {children}
    </div>
  );
}
