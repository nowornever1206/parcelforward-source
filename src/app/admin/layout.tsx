import type { Metadata } from "next";
import { Suspense } from "react";
import { AdminShell } from "@/components/layout/AdminShell";
import { Skeleton } from "@/components/ui";
import { requirePageUser } from "@/server/session";

export const metadata: Metadata = { title: { default: "Quản trị", template: "%s · Quản trị" } };

export default function AdminLayout({ children }: LayoutProps<"/admin">) {
  return (
    <Suspense fallback={<div className="content stack"><Skeleton height={36} width={240} /><Skeleton height={240} /></div>}>
      <Gate>{children}</Gate>
    </Suspense>
  );
}

async function Gate({ children }: { children: React.ReactNode }) {
  const user = await requirePageUser(["admin"]);
  return <AdminShell user={{ name: user.name, role: user.role }}>{children}</AdminShell>;
}
