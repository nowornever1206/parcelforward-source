import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { OfflineSyncBar } from "@/components/c/OfflineSyncBar";
import { Brand } from "@/components/layout/Brand";
import { LogoutButton } from "@/components/layout/LogoutButton";
import { Skeleton } from "@/components/ui";
import { requirePageUser } from "@/server/session";

export const metadata: Metadata = { title: { default: "Cổng đối tác", template: "%s · Cổng đối tác" } };

// Transfer partner portal (data layer 3): only external box codes and final receivers.
export default function PartnerLayout({ children }: LayoutProps<"/partner">) {
  return (
    <Suspense fallback={<div className="wh-main"><Skeleton height={240} /></div>}>
      <Gate>{children}</Gate>
    </Suspense>
  );
}

async function Gate({ children }: { children: React.ReactNode }) {
  const user = await requirePageUser(["partner"], { totpSetup: true }); // pages check again (unit 10a)
  return (
    <div className="wh">
      <header className="wh-top">
        <Brand href="/partner" sub="Đối tác trung chuyển" />
        <nav className="wh-links" aria-label="Điều hướng đối tác">
          <Link href="/partner">Chuyến được giao</Link>
          <Link href="/partner/password">Đổi mật khẩu</Link>
        </nav>
        <div className="wh-user"><span className="who">{user.name}</span><LogoutButton light /></div>
      </header>
      <main className="wh-main" id="main"><OfflineSyncBar userId={user.id} />{children}</main>
      <nav className="wh-bottom" aria-label="Điều hướng nhanh đối tác">
        <Link href="/partner">Chuyến</Link>
        <Link href="/partner/password">Mật khẩu</Link>
      </nav>
    </div>
  );
}
