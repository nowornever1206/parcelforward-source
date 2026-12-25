"use client";

import { useState } from "react";
import { cSaveAgencyRate } from "@/app/actions/cAdmin";
import { Alert, Button, Card, CardBody, CardHead, Input } from "@/components/ui";
import { useServerAction } from "@/components/useServerAction";

type RateRow = { routeId: number; routeCode: string; routeName: string; ratePerKgVnd: number; minFeeVnd: number };

// Spec 5.1 Ledger 1: Each agency maintains its own customer-facing tariff per route,
// completely separate from Owner's Ledger 2 consolidation freight.
export function AgencyRatesCard({ rates }: { rates: RateRow[] }) {
  const { busy, error, notice, setNotice, run } = useServerAction();
  const [vals, setVals] = useState<Record<number, { rate: string; min: string }>>(
    Object.fromEntries(rates.map((r) => [r.routeId, { rate: String(r.ratePerKgVnd), min: String(r.minFeeVnd) }])),
  );

  if (!rates.length) return null;

  return (
    <Card>
      <CardHead title="Công nợ khách: bảng giá riêng đại lý thu khách (tách biệt cước gom)" icon="tag" as="h2" />
      <CardBody>
        <div className="stack">
          {error ? <Alert tone="danger">{error}</Alert> : null}
          {notice ? <Alert tone="success">{notice}</Alert> : null}
          {rates.map((r) => {
            const cur = vals[r.routeId] ?? { rate: "0", min: "0" };
            return (
              <div key={r.routeId} className="review row-wrap" style={{ alignItems: "flex-end", justifyContent: "space-between", gap: 10 }}>
                <div style={{ minWidth: 180 }}>
                  <strong className="mono">{r.routeCode}</strong>
                  <div className="small muted">{r.routeName}</div>
                </div>
                <div className="row-wrap" style={{ alignItems: "flex-end", gap: 8 }}>
                  <Input
                    label="Đơn giá/kg (VND)"
                    inputMode="numeric"
                    value={cur.rate}
                    onChange={(e) => setVals((s) => ({ ...s, [r.routeId]: { ...cur, rate: e.target.value } }))}
                  />
                  <Input
                    label="Phí tối thiểu (VND)"
                    inputMode="numeric"
                    value={cur.min}
                    onChange={(e) => setVals((s) => ({ ...s, [r.routeId]: { ...cur, min: e.target.value } }))}
                  />
                  <Button
                    variant="secondary"
                    icon="check"
                    loading={busy}
                    onClick={() =>
                      run(
                        () => cSaveAgencyRate({
                          routeId: r.routeId,
                          ratePerKgVnd: Number(cur.rate.replace(/[.\s]/g, "")),
                          minFeeVnd: Number(cur.min.replace(/[.\s]/g, "")),
                        }),
                        () => setNotice(`Đã lưu bảng giá khách cho tuyến ${r.routeCode}.`),
                      )
                    }
                  >
                    Lưu giá
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      </CardBody>
    </Card>
  );
}
