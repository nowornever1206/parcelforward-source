import type { Metadata } from "next";
import { Suspense } from "react";
import { Skeleton } from "@/components/ui";
import { requireLegacyWarehousePage } from "@/server/session";
import { ScanView } from "./ScanView";

export const metadata: Metadata = { title: "Quét QR" };

export default function ScanPage() {
  return (
    <Suspense fallback={<Skeleton height={420} />}>
      <Gate />
    </Suspense>
  );
}

// Each page checks access itself, not only through the layout.
async function Gate() {
  await requireLegacyWarehousePage();
  return <ScanView />;
}
