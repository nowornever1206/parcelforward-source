import type { Metadata } from "next";
import { Suspense } from "react";
import { CustomerBar } from "@/components/c/CustomerBar";
import { CustomerGate } from "@/components/c/CustomerGate";
import { OrderWizard } from "@/components/c/order/OrderWizard";
import { Alert, Skeleton } from "@/components/ui";
import { publicRequestOptions } from "@/server/c/orders";
import { signedInCustomer } from "@/server/c/customerGate";
import { readDb } from "@/server/session";

export const metadata: Metadata = { title: "Tạo đơn gửi hàng" };

// Steps 1–2 of the order (who sends, where to); the link page continues from step 3 (owner decision 13/12/2026).
export default function NewRequestPage() {
  return (
    <Suspense fallback={<div className="pub-wrap"><Skeleton height={320} /></div>}>
      <CustomerGate page="Tạo đơn gửi hàng" next="/tao-don">
        <div className="pub-wrap">
          <div className="narrow stack-lg">
            <CustomerBar active="new" />
            <h1>Tạo đơn gửi hàng</h1>
            <Loader />
          </div>
        </div>
      </CustomerGate>
    </Suspense>
  );
}

async function Loader() {
  const o = await publicRequestOptions(await readDb());
  if (!o.agencies.length || (!o.domestic && !o.international)) return <Alert tone="info">Hiện chưa nhận đơn trực tuyến. Liên hệ đại lý.</Alert>;
  const me = await signedInCustomer();
  return <OrderWizard mode="new" agencies={o.agencies} kinds={{ domestic: o.domestic, international: o.international }} senderName={me?.name ?? ""} senderPhone="" kind="" destProvince="" destCountry="" />;
}
