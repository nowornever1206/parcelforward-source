"use client";

import Link from "next/link";
import { useState } from "react";
import { cConfirmQuote } from "@/app/actions/c";
import { Alert, Button, Card, CardBody, CardHead, Checkbox } from "@/components/ui";
import { useServerAction } from "@/components/useServerAction";
import { TERMS_PATH, TERMS_VERSION_LABEL } from "@/lib/terms";

const vnd = (v: number) => `${v.toLocaleString("vi-VN")} ₫`;

// Plan 09 R1 (sơ đồ khách B3, B5, B7): estimated price while waiting, then the agency's quote to accept.
export function QuoteCard({ token, routeName, estimateVnd, quote, sendMode, international = false, destCountry = "" }: {
  token: string;
  routeName: string;
  estimateVnd: number | null;
  quote: { feeVnd: number; note: string | null; confirmed: boolean } | null;
  sendMode: "pickup" | "dropoff";
  international?: boolean;
  destCountry?: string;
}) {
  const { busy, error, run } = useServerAction();
  const [terms, setTerms] = useState(false);
  return (
    <Card>
      <CardHead title="Giá và chặng vận chuyển" icon="tag" as="h2" />
      <CardBody>
        <div className="stack" data-testid="quote-card">
          <p className="small">Tuyến: <strong>{routeName}</strong>. Chặng: {sendMode === "dropoff" ? "bạn mang tới đại lý" : "tài xế lấy tại nhà"} → kho đại lý → {international ? <>bay tới {destCountry || "nước nhận"} → người nhận</> : <>xe gom → điểm trung chuyển → người nhận</>}.</p>
          {!quote ? (
            <>
              {estimateVnd !== null ? <p>Giá tạm tính theo cân bạn khai: <strong data-testid="quote-estimate">{vnd(estimateVnd)}</strong></p> : null}
              <Alert tone="info">Đại lý đang kiểm tra, báo giá sẽ hiện tại đây.</Alert>
            </>
          ) : (
            <>
              <p>Báo giá của đại lý: <strong className="h3" data-testid="quote-fee">{vnd(quote.feeVnd)}</strong></p>
              {quote.note ? <p className="small muted">Ghi chú của đại lý: {quote.note}</p> : null}
              {quote.confirmed ? (
                <Alert tone="success" title="Bạn đã đồng ý báo giá">
                  {sendMode === "dropoff" ? "Mang hàng tới đại lý và đưa mã QR bên dưới cho nhân viên." : "Tài xế sẽ tới lấy hàng. Đưa mã QR bên dưới cho tài xế."}
                  {" "}Nếu sửa khai báo, báo giá này sẽ bị hủy và đại lý phải báo giá lại.
                </Alert>
              ) : (
                <>
                  {error ? <Alert tone="danger">{error}</Alert> : null}
                  <Checkbox checked={terms} onChange={(e) => setTerms(e.target.checked)}>
                    Tôi đồng ý <Link href={TERMS_PATH} target="_blank">điều khoản dịch vụ</Link> ({TERMS_VERSION_LABEL}).
                  </Checkbox>
                  <Button size="lg" icon="check" loading={busy} onClick={() => run(() => cConfirmQuote(token, { termsAccepted: terms, feeVnd: quote.feeVnd }))}>
                    Đồng ý báo giá
                  </Button>
                </>
              )}
            </>
          )}
        </div>
      </CardBody>
    </Card>
  );
}
