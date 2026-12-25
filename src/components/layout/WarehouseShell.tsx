"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { Icon } from "@/components/icons/Icon";
import { Brand } from "./Brand";
import { LogoutButton } from "./LogoutButton";

// Warehouse staff work on phones and tablets: large touch targets, a bottom navigation bar on
// small screens and one big "Scan" button.
export function WarehouseShell({ user, children }: { user: { name: string; role: string }; children: ReactNode }) {
  const pathname = usePathname();
  const onHome = pathname === "/wh";
  const onScan = pathname.startsWith("/wh/scan");
  const onPack = pathname.startsWith("/wh/pack");
  const initials = user.name.split(" ").map((p) => p[0]).slice(-2).join("").toUpperCase();

  return (
    <div className="wh">
      <header className="wh-top">
        <Brand href="/wh" sub="Kho" />
        <nav className="wh-links" aria-label="Điều hướng kho">
          <Link href="/wh" aria-current={onHome ? "page" : undefined}><Icon name="dashboard" size={18} />Tổng quan</Link>
          <Link href="/wh/scan" aria-current={onScan ? "page" : undefined}><Icon name="scan" size={18} />Quét QR</Link>
          <Link href="/wh/pack" aria-current={onPack ? "page" : undefined}><Icon name="video" size={18} />Bàn đóng gói</Link>
          {user.role === "admin" ? <Link href="/admin"><Icon name="settings" size={18} />Quản trị</Link> : null}
        </nav>
        <div className="wh-user">
          <span className="who">{user.name}</span>
          <span className="avatar" aria-hidden="true">{initials}</span>
          <LogoutButton light />
        </div>
      </header>
      <main className="wh-main" id="main">{children}</main>
      <nav className="wh-bottom" aria-label="Điều hướng kho">
        <Link href="/wh" aria-current={onHome ? "page" : undefined}><Icon name="dashboard" size={22} />Tổng quan</Link>
        <Link href="/wh/scan" className="scan-fab" aria-current={onScan ? "page" : undefined}>
          <span className="fab" style={{ color: "#fff" }}><Icon name="scan" size={26} /></span>
          Quét
        </Link>
        {user.role === "admin" ? (
          <Link href="/admin"><Icon name="settings" size={22} />Quản trị</Link>
        ) : (
          <span className="who-tab"><Icon name="user" size={22} />{user.name.split(" ").slice(-1)[0]}</span>
        )}
      </nav>
    </div>
  );
}
