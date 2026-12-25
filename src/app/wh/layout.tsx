import type { Metadata } from "next";
import { Suspense } from "react";
import { WarehouseShell } from "@/components/layout/WarehouseShell";
import { Skeleton } from "@/components/ui";
import { requireLegacyWarehousePage } from "@/server/session";

export const metadata: Metadata = { title: { default: "Kho", template: "%s · Kho" } };

export default function WarehouseLayout({ children }: LayoutProps<"/wh">) {
  return (
    <Suspense fallback={<div className="wh-main stack"><Skeleton height={36} width={240} /><Skeleton height={240} /></div>}>
      <Gate>{children}</Gate>
    </Suspense>
  );
}

async function Gate({ children }: { children: React.ReactNode }) {
  const user = await requireLegacyWarehousePage(); // WQ-2: only owner or non-agency legacy warehouse staff
  return <WarehouseShell user={{ name: user.name, role: user.role }}>{children}</WarehouseShell>;
}
