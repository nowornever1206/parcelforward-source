import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Skeleton } from "@/components/ui";
import { normalizeOrderCode } from "@/lib/orderCode";
import { publicSettings } from "@/server/admin";
import { asCustomer, getDb } from "@/server/db";
import { getOrderDetail } from "@/server/orders";
import { customerOrderCode } from "@/server/session";
import { TrackLookup } from "../TrackLookup";
import { TrackDetail, type CustomerOrderView } from "./TrackDetail";
import { TrackC } from "./TrackC";
import { trackView } from "@/server/c/orders";
import { signedInCustomer } from "@/server/c/customerGate";
import { ownsOrder } from "@/server/c/customerAuth";
import { CustomerBar } from "@/components/c/CustomerBar";
import { CustomerGate } from "@/components/c/CustomerGate";

export const metadata: Metadata = { title: "Chi tiết đơn hàng" };

export default function TrackDetailPage({ params }: PageProps<"/track/[code]">) {
  return (
    <Suspense
      fallback={
        <div className="pub-wrap stack">
          <Skeleton height={36} width={280} />
          <Skeleton height={220} />
        </div>
      }
    >
      <Loader params={params} />
    </Suspense>
  );
}

async function Loader({ params }: { params: Promise<{ code: string }> }) {
  const code = normalizeOrderCode(decodeURIComponent((await params).code));
  const me = await signedInCustomer();
  if (!me) return <CustomerGate page="Tra cứu đơn hàng" next={`/track/${code}`}>{null}</CustomerGate>;
  // B-08: the customer proves access with code + sender phone (a signed cookie), or owns the order on their Google account.
  if ((await customerOrderCode()) !== code && !(await ownsOrder(await getDb(), me.id, code))) return <TrackLookup initialCode={code} sessionNeeded top={<CustomerBar active="track" />} />;
  const db = asCustomer(await getDb(), code); // unit 10b: this browser proved this one order
  const o = await getOrderDetail(db, code);
  if (!o) {
    const c = await trackView(db, code);
    if (!c) notFound();
    return <TrackC order={c} />;
  }
  const s = await publicSettings(db);
  // Only what the customer may see: no staff names, internal notes, incidents or media (C-07).
  const view: CustomerOrderView = {
    code: o.code,
    createdAt: o.createdAt,
    label: o.label,
    hasProblem: o.hasProblem,
    quoteState: o.quoteState,
    rejectReason: o.rejectReason,
    times: o.times,
    country: o.country,
    recipient: { name: o.recipient.name, address: o.recipient.address, postal: o.recipient.postal },
    parcels: o.parcels.map((p) => ({ seq: p.seq, declared: p.declared, actual: o.official ? p.actual : null })),
    items: o.items.map((i) => ({ id: i.id, name: i.name, qty: i.qty, declaredValueVnd: i.declaredValueVnd })),
    estimateVnd: o.estimate?.totalVnd ?? null,
    official: o.official ? { totalVnd: o.official.totalVnd, billableKg: o.official.billableKg } : null,
    paidVnd: o.paidVnd,
    carrier: o.stage === "dispatched" || o.stage === "completed" ? o.carrier : null,
    tracking: o.stage === "dispatched" || o.stage === "completed" ? o.tracking : null,
    paymentInstructions: { vi: s.paymentInstructionsVi, en: s.paymentInstructionsEn },
    contact: { phone: s.contactPhone, email: s.contactEmail },
  };
  return <TrackDetail order={view} />;
}
