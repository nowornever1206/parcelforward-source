import type { Metadata } from "next";
import { Suspense } from "react";
import { Skeleton } from "@/components/ui";
import { requirePageUser } from "@/server/session";
import { ScanRouter } from "./ScanRouter";

export const metadata: Metadata = { title: "Quét mã" };

export default function OpsScanPage() {
  return (
    <div className="stack-lg narrow">
      <div className="page-head" style={{ marginBottom: 0 }}>
        <div>
          <h1>Quét mã</h1>
          <p>Mã kiện, đơn, thùng, QR bàn giao hoặc QR của khách.</p>
        </div>
      </div>
      <Suspense fallback={<Skeleton height={160} />}>
        <ScanGate />
      </Suspense>
    </div>
  );
}

async function ScanGate() {
  const user = await requirePageUser(["admin", "manager", "staff", "driver"]);
  return <ScanRouter canScanToOwn={user.role === "staff" || user.role === "manager"} />;
}
