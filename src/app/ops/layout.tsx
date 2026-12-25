import type { Metadata } from "next";
import { Suspense } from "react";
import { OpsShell } from "@/components/layout/OpsShell";
import { Skeleton } from "@/components/ui";
import { requirePageUser } from "@/server/session";

export const metadata: Metadata = { title: { default: "Gom hàng", template: "%s · Gom hàng" } };

export default function OpsLayout({ children }: LayoutProps<"/ops">) {
  return (
    <Suspense fallback={<div className="wh-main stack"><Skeleton height={36} width={240} /><Skeleton height={240} /></div>}>
      <Gate>{children}</Gate>
    </Suspense>
  );
}

async function Gate({ children }: { children: React.ReactNode }) {
  // Layouts are not the boundary (every page checks); this lets the two-step setup page render (unit 10a).
  const user = await requirePageUser(["admin", "manager", "staff", "driver"], { totpSetup: true });
  const agency = user.agencyId ? user.agencyCode ?? null : null;
  return <OpsShell user={{ id: user.id, name: user.name, role: user.role, agency }}>{children}</OpsShell>;
}
