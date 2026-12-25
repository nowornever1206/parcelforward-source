import { OrderTimeline } from "@/components/c/OrderProgress";
import Link from "next/link";
import { redirect } from "next/navigation";
import type { Metadata } from "next";
import QRCode from "qrcode";
import { Suspense } from "react";
import { Alert, Badge, ButtonLink, Card, CardBody, CardHead, Skeleton } from "@/components/ui";
import { LINK_LOCKED_MESSAGE, linkGate } from "@/server/c/limits";
import { customerViewForCode, publicRequestOptions } from "@/server/c/orders";
import { clientKey } from "@/server/clientKey";
import { customerSessionToken, linkDeviceCookie, readDb, verifiedCustomerProfile } from "@/server/session";
import { customerForSession, linkLoginState } from "@/server/c/customerAuth";
import { LinkLogin } from "./LinkLogin";
import { POLICY_PATH } from "@/lib/policy";
import { customerStatusText } from "@/lib/c/labels";
import { OrderWizard } from "@/components/c/order/OrderWizard";
import { CustomerBar } from "@/components/c/CustomerBar";
import { Brand } from "@/components/layout/Brand";
import { QuoteCard } from "./QuoteCard";
import { VerifyDevice } from "./VerifyDevice";
import { TERMS_PATH } from "@/lib/terms";

export const metadata: Metadata = { title: "Khai báo gửi hàng", robots: { index: false } };

// Customer link (layer 1). The secret token finds the order; the sender signs in to open it (owner decision 12/12/2026).
export default function CustomerLinkPage({ params, searchParams }: PageProps<"/k/[token]">) {
  return (
    <>
    <header className="pub-head"><div className="pub-head-in"><Brand /></div></header>
    <main className="pub-wrap narrow stack-lg" id="main">
      <Suspense fallback={<Skeleton height={400} />}>
        <Loader params={params} searchParams={searchParams} />
      </Suspense>
      <p className="tiny muted"><Link href={POLICY_PATH}>Chính sách xử lý dữ liệu cá nhân</Link> · <Link href={TERMS_PATH}>Điều khoản dịch vụ</Link></p>
    </main>
    </>
  );
}

async function Loader({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const token = (await params).token;
  const sp = await searchParams;
  const db = await readDb();
  const gate = await linkGate(db, token, await clientKey());
  if (gate.status === "locked") return <Alert tone="danger" title="Tạm khóa">{LINK_LOCKED_MESSAGE(gate.minutes)}</Alert>;
  // Unit 01: a finished, cancelled or expired order keeps only the tracking page (status and tracking, no form).
  if (gate.status === "closed") redirect(`/track/${encodeURIComponent(gate.code)}`);
  const verifiedCust = await verifiedCustomerProfile();
  const v = gate.status === "ok" ? await customerViewForCode(db, gate.code, verifiedCust, await linkDeviceCookie(gate.code)) : null;
  if (!v) return <Alert tone="danger" title="Link không hợp lệ hoặc đã hết hạn">Liên hệ đại lý để nhận link mới.</Alert>;
  const head = (
    <div>
      <h1>Khai báo gửi hàng</h1>
      <p className="small muted">Mã đơn của bạn: <strong className="mono" data-testid="order-code">{v.code}</strong></p>
      <span data-testid="customer-status"><Badge tone="info">{customerStatusText(v.status, v.statusVi)}</Badge></span>
    </div>
  );
  const self = `/k/${encodeURIComponent(token)}`;
  // Owner decision 12/12/2026: the link opens only for the Google account that owns the order (the first to open it).
  const login = await linkLoginState(db, v.code, await customerForSession(db, await customerSessionToken()));
  if (!login.owns) {
    return (
      <>
        {head}
        <LinkLogin next={self} otherOwner={login.otherOwner} />
      </>
    );
  }
  // Two screens: the form (first declaration, or "Sửa khai báo"), and the order screen after it (quote, QR, parcel codes).
  const editing = v.status !== "cancelled" && !v.needsDevice && v.editable && (!v.declared || sp.sua === "1");
  if (editing) {
    const o = await publicRequestOptions(db);
    // From "Tạo đơn" (steps 1–2 done) the form opens on step 3; a link from the agency starts at step 1.
    const start = sp.buoc === "3" && !v.declared ? 2 : 0;
    return (
      <>
        <CustomerBar />
        {head}
        {v.declared ? <p><Link href={self}>← Không sửa nữa, về trang đơn</Link></p> : null}
        <OrderWizard mode="link" token={token} agencyName={v.agencyName} declared={v.declared} senderAddress={v.senderAddressPrefill} customerCode={v.customerCode}
          kinds={{ domestic: o.domestic, international: o.international }} senderName={v.senderNamePrefill} senderPhone={v.senderPhone}
          kind={v.international ? "international" : "domestic"} destProvince={v.destProvince} destCountry={v.destCountry}
          canChangeDest={v.canChangeDest} parcelsEditable={v.parcelsEditable} photoCount={v.photoCount} quoteAccepted={Boolean(v.quote?.confirmed)} startStep={start} />
      </>
    );
  }
  const qr = v.pickupPayload ? await QRCode.toString(v.pickupPayload, { type: "svg", margin: 1 }) : null;
  return (
    <>
      <CustomerBar />
      {head}

      {sp.xong ? (
        <Alert tone="success" title={sp.xong === "sua" ? "Đã lưu thay đổi" : "Đã gửi khai báo"}>
          {sp.xong === "sua" ? "Nếu đã có báo giá mà bạn sửa nội dung, đại lý sẽ báo giá lại." : "Đại lý sẽ kiểm tra và gửi báo giá ngay trên trang này."}
        </Alert>
      ) : null}

      {v.status === "cancelled" ? (
        <Alert tone="danger" title="Đơn này đã bị hủy">Không cần khai báo hay giao hàng. Muốn gửi lại, liên hệ đại lý.</Alert>
      ) : (
        <Card>
          <CardHead title="Đơn của bạn đang ở đâu" icon="map-pin" as="h2" />
          <CardBody><OrderTimeline status={v.status} statusVi={v.statusVi} /></CardBody>
        </Card>
      )}

      {v.needsDevice && v.status !== "cancelled" ? <VerifyDevice token={token} /> : null}

      {v.status === "declared" && !v.needsDevice ? <QuoteCard token={token} routeName={v.routeName} estimateVnd={v.estimateVnd} quote={v.quote} sendMode={v.sendMode} international={v.international} destCountry={v.destCountryVi} /> : null}

      {v.ellieTracking ? (
        <Alert tone="success" title="Đã giao hãng"><span data-testid="ellie-tracking">Mã vận đơn: <strong className="mono">{v.ellieTracking}</strong></span>.</Alert>
      ) : null}

      {v.showPickupQr && qr ? (
        <Card>
          <CardHead title={v.sendMode === "dropoff" ? "Đưa mã này cho nhân viên đại lý khi mang hàng tới" : "Đưa mã này cho tài xế khi giao hàng"} icon="scan" as="h2" />
          <CardBody>
            <div className="stack-sm" style={{ alignItems: "center", textAlign: "center" }}>
              <div className="qr" dangerouslySetInnerHTML={{ __html: qr }} />
              <span className="small">Mã nhận hàng: <strong className="mono" data-testid="pickup-pin">{v.pickupPayload!.split(":")[2]}</strong></span>
            </div>
          </CardBody>
        </Card>
      ) : null}

      {v.parcels.length ? (
        <Card>
          <CardHead title={`Mã kiện (${v.parcels.length})`} icon="box" as="h2" />
          <CardBody>
            <p className="small muted" style={{ marginBottom: 8 }}>Ghi từng mã lên một kiện (hoặc đại lý in tem dán giúp).</p>
            <ul className="plain-list mono stack-sm" data-testid="customer-parcels">{v.parcels.map((p) => <li key={p}>{p}</li>)}</ul>
          </CardBody>
        </Card>
      ) : null}

      {v.status === "cancelled" || v.needsDevice ? null : v.editable ? (
        <ButtonLink href={`${self}?sua=1`} variant="secondary" icon="edit">Sửa khai báo</ButtonLink>
      ) : (
        <Alert tone="info" title="Thông tin đã khóa">Kho đã bắt đầu kiểm. Cần sửa thì liên hệ đại lý.</Alert>
      )}
    </>
  );
}
