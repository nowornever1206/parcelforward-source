"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { Icon, type IconName } from "@/components/icons/Icon";
import { Brand } from "./Brand";
import { LogoutButton } from "./LogoutButton";

type NavItem = { href?: string; label: string; icon: IconName; tag?: string };

const OPERATIONS: NavItem[] = [
  { href: "/admin", label: "Tổng quan", icon: "dashboard" },
  { href: "/ops", label: "Gom hàng đa đại lý", icon: "truck" },
  { label: "Báo cáo", icon: "chart", tag: "P2" },
];

const CONFIG: NavItem[] = [
  { href: "/admin/pricing", label: "Giá cước & danh mục", icon: "tag" },
  { href: "/admin/settings", label: "Cài đặt & thông tin kho", icon: "settings" },
  { href: "/admin/staff", label: "Nhân viên", icon: "user" },
];

function isActive(pathname: string, href: string) {
  return href === "/admin" ? pathname === "/admin" : pathname === href || pathname.startsWith(`${href}/`);
}

function NavList({ items, pathname, onNavigate }: { items: NavItem[]; pathname: string; onNavigate: () => void }) {
  return (
    <div className="nav">
      {items.map((it) =>
        it.href ? (
          <Link key={it.label} href={it.href} className="nav-link" aria-current={isActive(pathname, it.href) ? "page" : undefined} onClick={onNavigate}>
            <Icon name={it.icon} size={19} />
            {it.label}
          </Link>
        ) : (
          <span key={it.label} className="nav-link is-soon" aria-disabled="true" title="Chưa có trong bản này">
            <Icon name={it.icon} size={19} />
            {it.label}
            <span className="nav-tag">{it.tag}</span>
          </span>
        ),
      )}
    </div>
  );
}

export function AdminShell({ user, children }: { user: { name: string; role: string }; children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const close = () => setOpen(false);
  const initials = user.name.split(" ").map((p) => p[0]).slice(-2).join("").toUpperCase();

  function search(e: FormEvent) {
    e.preventDefault();
    router.push(`/admin/orders?q=${encodeURIComponent(q.trim())}`);
  }

  return (
    <div className={`admin ${open ? "is-open" : ""}`}>
      <aside className="sidebar" aria-label="Điều hướng quản trị">
        <Brand href="/admin" sub="Quản trị" />
        <div className="nav-title">Vận hành</div>
        <NavList items={OPERATIONS} pathname={pathname} onNavigate={close} />
        <div className="nav-title">Cấu hình</div>
        <NavList items={CONFIG} pathname={pathname} onNavigate={close} />
        <div className="sidebar-foot">
          <span className="avatar" aria-hidden="true">{initials}</span>
          <div style={{ minWidth: 0 }}>
            <div className="strong" style={{ color: "#fff" }}>{user.name}</div>
            <div className="tiny" style={{ opacity: 0.7 }}>{user.role === "admin" ? "Chủ hệ thống" : "Nhân viên"}</div>
          </div>
          <span style={{ marginLeft: "auto" }}><LogoutButton light /></span>
        </div>
      </aside>
      <div className="drawer-backdrop" onClick={close} aria-hidden="true" />

      <div className="admin-main">
        <header className="topbar">
          <button type="button" className="icon-btn menu-btn" onClick={() => setOpen(true)} aria-label="Mở menu">
            <Icon name="menu" size={22} />
          </button>
          <form className="search" role="search" onSubmit={search}>
            <Icon name="search" size={18} className="icon-left" />
            <input type="search" className="input" placeholder="Tìm mã đơn, tên khách, số điện thoại…" aria-label="Tìm đơn hàng" value={q} onChange={(e) => setQ(e.target.value)} />
          </form>
        </header>
        <main className="content" id="main">{children}</main>
      </div>
    </div>
  );
}
