"use client";

import { useState } from "react";
import { saveCategoryAction, saveCountryAction, saveSettingsAction, saveTiersAction } from "@/app/actions/admin";
import {
  Alert, Badge, Button, Card, CardBody, CardHead, Checkbox, DataTable, EmptyState, Input, KeyValue, Modal, Select, Tabs,
} from "@/components/ui";
import type { Column, TabItem } from "@/components/ui";
import { useServerAction } from "@/components/useServerAction";
import { formatKg, formatVnd } from "@/lib/format";
import { computeQuote, findTier } from "@/lib/pricing";

type Tier = { fromHalfKg: number; toHalfKg: number | null; perKgVnd: number };
type Country = { code: string; nameVi: string; nameEn: string; active: boolean; minPriceVnd: number; tiers: Tier[] };
type Category = { id: number; nameVi: string; nameEn: string; active: boolean };
type Rules = { divisor: number; packagingFeeVnd: number; confirmThresholdVnd: number };
type TierForm = { from: string; to: string; rate: string };

const num = (s: string) => Number(String(s).replace(/[.\s]/g, "").replace(",", "."));
const kgNum = (s: string) => Number(String(s).replace(",", ".").trim());
const toForm = (t: Tier): TierForm => ({ from: String(t.fromHalfKg / 2), to: t.toHalfKg === null ? "" : String(t.toHalfKg / 2), rate: String(t.perKgVnd) });

export function PricingManager({ countries, categories, rules, pricingIsSample }: { countries: Country[]; categories: Category[]; rules: Rules; pricingIsSample: boolean }) {
  const { busy, error, notice, setNotice, run } = useServerAction();
  const [code, setCode] = useState(countries[0]?.code ?? "");
  const country = countries.find((c) => c.code === code);
  const [tierForm, setTierForm] = useState<TierForm[]>(() => (country?.tiers ?? []).map(toForm));
  const [countryEdit, setCountryEdit] = useState<null | { code: string; nameVi: string; nameEn: string; active: boolean; minPrice: string; isNew: boolean }>(null);
  const [catEdit, setCatEdit] = useState<null | { id?: number; nameVi: string; nameEn: string; active: boolean }>(null);
  const [ruleForm, setRuleForm] = useState({ divisor: String(rules.divisor), packaging: String(rules.packagingFeeVnd), threshold: String(rules.confirmThresholdVnd) });

  function pickCountry(c: string) {
    setCode(c);
    setTierForm((countries.find((x) => x.code === c)?.tiers ?? []).map(toForm));
  }

  // kg (0.5 steps) on screen; half-kilogram integers in the database.
  const parsedTiers: Tier[] = tierForm.map((t) => ({ fromHalfKg: Math.round(kgNum(t.from) * 2), toHalfKg: t.to.trim() === "" ? null : Math.round(kgNum(t.to) * 2), perKgVnd: Math.round(num(t.rate)) }));

  const countryCols: Column<Country>[] = [
    { key: "code", header: "Mã", render: (c) => <strong className="mono">{c.code}</strong> },
    { key: "name", header: "Tên", render: (c) => <>{c.nameVi} <span className="muted small">/ {c.nameEn}</span></> },
    { key: "min", header: "Giá tối thiểu", align: "right", render: (c) => <span className="num">{formatVnd(c.minPriceVnd)}</span> },
    { key: "tiers", header: "Số bậc", align: "right", render: (c) => <span className="num">{c.tiers.length}</span> },
    { key: "state", header: "Trạng thái", render: (c) => (c.active ? <Badge tone="success">Đang nhận đơn</Badge> : <Badge>Tắt</Badge>) },
    { key: "act", header: "", align: "right", render: (c) => <Button size="sm" variant="ghost" icon="edit" onClick={() => setCountryEdit({ code: c.code, nameVi: c.nameVi, nameEn: c.nameEn, active: c.active, minPrice: String(c.minPriceVnd), isNew: false })}>Sửa</Button> },
  ];

  const catCols: Column<Category>[] = [
    { key: "vi", header: "Tên (Việt)", render: (c) => c.nameVi },
    { key: "en", header: "Tên (Anh)", render: (c) => c.nameEn },
    { key: "state", header: "Trạng thái", render: (c) => (c.active ? <Badge tone="success">Đang dùng</Badge> : <Badge>Tắt</Badge>) },
    { key: "act", header: "", align: "right", render: (c) => <Button size="sm" variant="ghost" icon="edit" onClick={() => setCatEdit({ ...c })}>Sửa</Button> },
  ];

  const tabs: TabItem[] = [
    {
      id: "rates",
      label: "Bảng giá theo bậc",
      icon: "list",
      content: (
        <Card>
          <CardHead
            title="Đơn giá theo kg"
            icon="tag"
            as="h3"
            action={
              <Select label="Nước" value={code} onChange={(e) => pickCountry(e.target.value)}>
                {countries.map((c) => <option key={c.code} value={c.code}>{c.nameVi} ({c.code})</option>)}
              </Select>
            }
          />
          <CardBody>
            {!country ? (
              <EmptyState icon="globe" title="Chưa có nước nào">Thêm nước ở tab Nước nhận trước.</EmptyState>
            ) : (
              <div className="stack">
                <p className="small muted">Bậc liền nhau, bước 0,5 kg; trống &quot;đến&quot; = trở lên.</p>
                {tierForm.map((t, i) => (
                  <div key={i} className="grid-4 parcel-grid tier-row">
                    <Input label={`Bậc ${i + 1}: từ (kg)`} inputMode="decimal" value={t.from} onChange={(e) => setTierForm((all) => all.map((x, j) => (j === i ? { ...x, from: e.target.value } : x)))} />
                    <Input label="Đến (kg)" inputMode="decimal" placeholder="trở lên" value={t.to} onChange={(e) => setTierForm((all) => all.map((x, j) => (j === i ? { ...x, to: e.target.value } : x)))} />
                    <Input label="Đơn giá / kg" affix="₫" inputMode="numeric" value={t.rate} onChange={(e) => setTierForm((all) => all.map((x, j) => (j === i ? { ...x, rate: e.target.value } : x)))} />
                    <div style={{ alignSelf: "end" }}>
                      <Button variant="ghost" icon="trash" onClick={() => setTierForm((all) => all.filter((_, j) => j !== i))} aria-label={`Xóa bậc ${i + 1}`}>Xóa</Button>
                    </div>
                  </div>
                ))}
                <div className="row-wrap">
                  <Button
                    variant="secondary"
                    icon="plus"
                    onClick={() => setTierForm((all) => {
                      const last = all.at(-1);
                      const from = last ? (last.to.trim() ? kgNum(last.to) + 0.5 : kgNum(last.from) + 0.5) : 0.5;
                      return [...all.map((x, j) => (j === all.length - 1 && !x.to.trim() ? { ...x, to: String(from - 0.5) } : x)), { from: String(from), to: "", rate: "" }];
                    })}
                  >
                    Thêm bậc
                  </Button>
                  <Button icon="check" loading={busy} onClick={() => run(() => saveTiersAction(code, parsedTiers), () => setNotice(`Đã lưu bảng giá ${country.nameVi}.`))}>Lưu bảng giá</Button>
                </div>
              </div>
            )}
          </CardBody>
        </Card>
      ),
    },
    {
      id: "countries",
      label: "Nước nhận",
      icon: "globe",
      content: (
        <Card>
          <CardHead title="Nước nhận hàng" icon="globe" as="h3" action={<Button size="sm" icon="plus" onClick={() => setCountryEdit({ code: "", nameVi: "", nameEn: "", active: true, minPrice: "", isNew: true })}>Thêm nước</Button>} />
          <DataTable caption="Danh sách nước" columns={countryCols} rows={countries} rowKey={(c) => c.code} />
          <div className="card-foot small muted">Nước tắt không hiện cho khách.</div>
        </Card>
      ),
    },
    {
      id: "rules",
      label: "Quy tắc chung",
      icon: "ruler",
      content: (
        <Card>
          <CardHead title="Quy tắc tính cước dùng chung" icon="ruler" as="h3" />
          <CardBody>
            <div className="stack">
              <div className="grid-2">
                <Input label="Số chia thể tích" hint="Cân thể tích = dài × rộng × cao (cm) ÷ số chia." inputMode="numeric" value={ruleForm.divisor} onChange={(e) => setRuleForm({ ...ruleForm, divisor: e.target.value })} />
                <Input label="Phí đóng gói cố định mỗi đơn" affix="₫" inputMode="numeric" value={ruleForm.packaging} onChange={(e) => setRuleForm({ ...ruleForm, packaging: e.target.value })} />
                <Input label="Ngưỡng cần khách xác nhận giá" hint="Lệch hơn số này thì khách phải xác nhận." affix="₫" inputMode="numeric" value={ruleForm.threshold} onChange={(e) => setRuleForm({ ...ruleForm, threshold: e.target.value })} />
              </div>
              <KeyValue rows={[["Làm tròn cân", "Lên bội 0,5 kg từng kiện, rồi cộng"], ["Chọn bậc", "Theo tổng cân tính cước của cả đơn"], ["Làm tròn tiền", "Chỉ tổng cuối, lên tới 1 đồng"]]} />
              <div>
                <Button
                  icon="check"
                  loading={busy}
                  onClick={() => run(() => saveSettingsAction({ volumetric_divisor: String(num(ruleForm.divisor)), packaging_fee_vnd: String(num(ruleForm.packaging)), confirm_threshold_vnd: String(num(ruleForm.threshold)) }), () => setNotice("Đã lưu quy tắc chung."))}
                >
                  Lưu quy tắc
                </Button>
              </div>
            </div>
          </CardBody>
        </Card>
      ),
    },
    {
      id: "categories",
      label: "Nhóm sản phẩm",
      icon: "box",
      content: (
        <Card>
          <CardHead title="Nhóm sản phẩm khách chọn khi khai hàng" icon="box" as="h3" action={<Button size="sm" icon="plus" onClick={() => setCatEdit({ nameVi: "", nameEn: "", active: true })}>Thêm nhóm</Button>} />
          <DataTable caption="Nhóm sản phẩm" columns={catCols} rows={categories} rowKey={(c) => String(c.id)} />
        </Card>
      ),
    },
    {
      id: "surcharges",
      label: "Phụ phí",
      icon: "tag",
      content: (
        <Card>
          <EmptyState icon="tag" title="Chưa có phụ phí nào">
            Chưa dùng phụ phí.
          </EmptyState>
        </Card>
      ),
    },
    {
      id: "calc",
      label: "Thử tính giá",
      icon: "chart",
      content: country ? <Calculator country={country} tiers={parsedTiers} rules={{ ...rules, divisor: num(ruleForm.divisor) || rules.divisor, packagingFeeVnd: num(ruleForm.packaging) }} /> : <EmptyState icon="globe" title="Chưa có nước nào">Thêm nước trước.</EmptyState>,
    },
  ];

  return (
    <>
      {pricingIsSample ? <Alert tone="warning" title="Bảng giá đang là giá mẫu">Lưu bảng giá thật cho từng nước để bỏ nhãn này.</Alert> : null}
      {error ? <Alert tone="danger">{error}</Alert> : null}
      {notice ? <Alert tone="success">{notice}</Alert> : null}
      <Tabs label="Cấu hình giá" items={tabs} />

      <Modal
        open={countryEdit !== null}
        onClose={() => setCountryEdit(null)}
        title={countryEdit?.isNew ? "Thêm nước" : `Sửa ${countryEdit?.code ?? ""}`}
        confirmLabel="Lưu"
        confirmDisabled={busy}
        onConfirm={() => {
          if (!countryEdit) return;
          const c = countryEdit;
          void run(() => saveCountryAction({ code: c.code, nameVi: c.nameVi, nameEn: c.nameEn, active: c.active, minPriceVnd: num(c.minPrice) }), () => setCountryEdit(null));
        }}
      >
        {countryEdit ? (
          <div className="stack">
            <Input label="Mã nước (2 chữ, ví dụ US)" value={countryEdit.code} disabled={!countryEdit.isNew} onChange={(e) => setCountryEdit({ ...countryEdit, code: e.target.value.toUpperCase() })} maxLength={2} />
            <Input label="Tên tiếng Việt" value={countryEdit.nameVi} onChange={(e) => setCountryEdit({ ...countryEdit, nameVi: e.target.value })} />
            <Input label="Tên tiếng Anh" value={countryEdit.nameEn} onChange={(e) => setCountryEdit({ ...countryEdit, nameEn: e.target.value })} />
            <Input label="Giá tối thiểu mỗi đơn" affix="₫" inputMode="numeric" value={countryEdit.minPrice} onChange={(e) => setCountryEdit({ ...countryEdit, minPrice: e.target.value })} />
            <Checkbox checked={countryEdit.active} onChange={(e) => setCountryEdit({ ...countryEdit, active: e.target.checked })}>Đang nhận đơn</Checkbox>
          </div>
        ) : null}
      </Modal>

      <Modal
        open={catEdit !== null}
        onClose={() => setCatEdit(null)}
        title={catEdit?.id ? "Sửa nhóm" : "Thêm nhóm"}
        confirmLabel="Lưu"
        confirmDisabled={busy}
        onConfirm={() => {
          if (!catEdit) return;
          const c = catEdit;
          void run(() => saveCategoryAction(c), () => setCatEdit(null));
        }}
      >
        {catEdit ? (
          <div className="stack">
            <Input label="Tên tiếng Việt" value={catEdit.nameVi} onChange={(e) => setCatEdit({ ...catEdit, nameVi: e.target.value })} />
            <Input label="Tên tiếng Anh" value={catEdit.nameEn} onChange={(e) => setCatEdit({ ...catEdit, nameEn: e.target.value })} />
            <Checkbox checked={catEdit.active} onChange={(e) => setCatEdit({ ...catEdit, active: e.target.checked })}>Đang dùng</Checkbox>
          </div>
        ) : null}
      </Modal>
    </>
  );
}

function Calculator({ country, tiers, rules }: { country: Country; tiers: Tier[]; rules: Rules }) {
  const [rows, setRows] = useState([{ w: "", l: "", wd: "", h: "" }]);
  const valid = rows
    .map((r) => ({ actualKg: kgNum(r.w), lengthCm: kgNum(r.l), widthCm: kgNum(r.wd), heightCm: kgNum(r.h) }))
    .filter((p) => [p.actualKg, p.lengthCm, p.widthCm, p.heightCm].every((v) => Number.isFinite(v) && v > 0));
  const result = valid.length ? computeQuote(valid, { divisor: rules.divisor, tiers, minPriceVnd: country.minPriceVnd, packagingFeeVnd: rules.packagingFeeVnd }) : null;
  const tier = result?.ok ? findTier(tiers, result.quote.billableHalfKg) : undefined;

  return (
    <div className="grid-2">
      <Card>
        <CardHead title="Kiện hàng thử" icon="box" as="h3" action={<Button size="sm" variant="secondary" icon="plus" onClick={() => setRows((r) => [...r, { w: "", l: "", wd: "", h: "" }])}>Thêm kiện</Button>} />
        <CardBody>
          <div className="stack">
            {rows.map((r, i) => (
              <div key={i} className="grid-4 parcel-grid">
                <Input label={`Kiện ${i + 1}: cân (kg)`} inputMode="decimal" value={r.w} onChange={(e) => setRows((p) => p.map((x, j) => (j === i ? { ...x, w: e.target.value } : x)))} />
                <Input label="Dài (cm)" inputMode="decimal" value={r.l} onChange={(e) => setRows((p) => p.map((x, j) => (j === i ? { ...x, l: e.target.value } : x)))} />
                <Input label="Rộng (cm)" inputMode="decimal" value={r.wd} onChange={(e) => setRows((p) => p.map((x, j) => (j === i ? { ...x, wd: e.target.value } : x)))} />
                <Input label="Cao (cm)" inputMode="decimal" value={r.h} onChange={(e) => setRows((p) => p.map((x, j) => (j === i ? { ...x, h: e.target.value } : x)))} />
              </div>
            ))}
          </div>
        </CardBody>
      </Card>
      <Card>
        <CardHead title={`Kết quả (${country.nameVi})`} icon="check-circle" as="h3" />
        <CardBody>
          {!result ? (
            <p className="small muted">Nhập cân và kích thước để thử.</p>
          ) : result.ok ? (
            <div className="stack">
              <KeyValue
                rows={[
                  ["Cân tính cước của đơn", <span key="k" className="num strong">{formatKg(result.quote.billableKg)}</span>],
                  ["Bậc", tier ? `${formatKg(tier.fromHalfKg / 2)} – ${tier.toHalfKg === null ? "trở lên" : formatKg(tier.toHalfKg / 2)}` : "—"],
                  ["Đơn giá theo kg", <span key="r" className="num">{formatVnd(result.quote.perKgVnd)}</span>],
                  ["Giá tối thiểu", <span key="m" className="num">{formatVnd(result.quote.minPriceVnd)}{result.quote.minApplied ? " (áp dụng)" : ""}</span>],
                  ["Phí đóng gói", <span key="p" className="num">{formatVnd(result.quote.packagingFeeVnd)}</span>],
                ]}
              />
              <div className="quote-total"><span>Tổng</span><strong className="num">{formatVnd(result.quote.totalVnd)}</strong></div>
            </div>
          ) : (
            <Alert tone="warning">Không có bậc giá phù hợp với cân nặng này.</Alert>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
