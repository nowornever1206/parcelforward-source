import type { Metadata } from "next";
import { Suspense } from "react";
import { Skeleton } from "@/components/ui";
import { requirePageUser } from "@/server/session";
import { PrivacyTool } from "./PrivacyTool";

export const metadata: Metadata = { title: "Yêu cầu về dữ liệu" };

export default function PrivacyPage() {
  return (
    <div className="stack-lg">
      <div>
        <h1>Yêu cầu về dữ liệu cá nhân</h1>
        <p className="small muted">Chỉ xóa đơn đã giao/hủy; giữ mã đơn, số tiền, công nợ.</p>
      </div>
      <Suspense fallback={<Skeleton height={200} />}>
        <Gate />
      </Suspense>
    </div>
  );
}

async function Gate() {
  await requirePageUser(["admin"]);
  return <PrivacyTool />;
}
