"use client";

import Link, { useLinkStatus } from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { Icon, type IconName } from "@/components/icons/Icon";
import { OfflineSyncBar } from "@/components/c/OfflineSyncBar";
import { ROLE_VI } from "@/lib/c/labels";
import { Brand } from "./Brand";
import { LogoutButton } from "./LogoutButton";

// One product, one app per job (owner decision 13/12/2026): Harmony Admin, Manager, Kho, Ship.
const APP: Record<string, string> = { admin: "Admin", manager: "Manager", staff: "Kho", driver: "Ship" };
const appName = (u: { role: string; agency?: string | number | null }) => [APP[u.role] ?? "Nội bộ", u.agency ? `Đại lý ${u.agency}` : ""].filter(Boolean).join(" · ");

type Item = { href: string; label: string; icon: IconName; roles: string[]; section: "ops" | "manage" };

const ITEMS: Item[] = [
  { href: "/ops", label: "Tổng quan", icon: "dashboard", roles: ["admin", "manager", "staff", "driver"], section: "ops" },
  { href: "/ops/scan", label: "Quét mã", icon: "scan", roles: ["admin", "manager", "staff", "driver"], section: "ops" },
  { href: "/ops/orders", label: "Đơn", icon: "file", roles: ["admin", "manager", "staff", "driver"], section: "ops" },
  { href: "/ops/handovers", label: "Bàn giao", icon: "inbox", roles: ["admin", "manager", "staff", "driver"], section: "ops" },
  { href: "/ops/boxes", label: "Thùng", icon: "package", roles: ["admin", "manager", "staff"], section: "ops" },
  { href: "/ops/bags", label: "Bao tổng", icon: "box", roles: ["admin", "manager", "staff"], section: "ops" },
  { href: "/ops/trips", label: "Chuyến gom", icon: "truck", roles: ["admin", "manager", "staff", "driver"], section: "ops" },
  { href: "/ops/incidents", label: "Sự cố", icon: "alert", roles: ["admin", "manager", "staff"], section: "ops" },
  { href: "/ops/ledger", label: "Công nợ", icon: "credit-card", roles: ["admin", "manager"], section: "manage" },
  { href: "/ops/bang-gia", label: "Bảng giá vốn", icon: "list", roles: ["admin", "manager"], section: "manage" },
  { href: "/ops/accounts", label: "Đại lý & tài khoản", icon: "users", roles: ["admin", "manager"], section: "manage" },
  { href: "/ops/routes", label: "Tuyến & giá gom", icon: "tag", roles: ["admin"], section: "manage" },
  { href: "/ops/settings", label: "Cài đặt gom hàng", icon: "settings", roles: ["admin"], section: "manage" },
  { href: "/ops/privacy", label: "Yêu cầu dữ liệu", icon: "users", roles: ["admin"], section: "manage" },
  { href: "/ops/audit", label: "Nhật ký truy cập", icon: "shield", roles: ["admin"], section: "manage" },
  { href: "/ops/password", label: "Đổi mật khẩu", icon: "settings", roles: ["admin", "manager", "staff", "driver"], section: "manage" },
];
// Phone bar (max 5): scan in the middle, like field apps of the trade. Warehouse people get "Thùng" instead
// of "Chuyến gom" (trips stay in the menu); drivers and the owner keep trips.
const BOTTOM = ["/ops", "/ops/orders", "/ops/scan", "/ops/handovers", "/ops/trips"];
const BOTTOM_WAREHOUSE = ["/ops", "/ops/orders", "/ops/scan", "/ops/handovers", "/ops/boxes"];

export function OpsShell({ user, children }: { user: { id: number; name: string; role: string; agency: string | null }; children: ReactNode }) {
  const pathname = usePathname();
  const [drawerOpen, setDrawerOpen] = useState(false);

  useEffect(() => {
    if (!drawerOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setDrawerOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drawerOpen]);

  const items = ITEMS.filter((i) => i.roles.includes(user.role));
  const opsItems = items.filter((i) => i.section === "ops");
  const manageItems = items.filter((i) => i.section === "manage");
  const bottom = (user.role === "staff" || user.role === "manager" ? BOTTOM_WAREHOUSE : BOTTOM).map((h) => items.find((i) => i.href === h)).filter((i): i is Item => Boolean(i));
  const active = (href: string) => (href === "/ops" ? pathname === "/ops" : pathname.startsWith(href));

  return (
    <div className="wh">
      <header className="wh-top">
        <button
          type="button"
          className="icon-btn wh-menu-btn"
          aria-label="Mở menu điều hướng"
          aria-expanded={drawerOpen}
          onClick={() => setDrawerOpen(true)}
        >
          <Icon name="menu" size={22} />
        </button>
        <Brand href="/ops" sub={appName(user)} />
        <form action="/ops/search" method="post" role="search" className="wh-search">
          <input className="input" name="q" type="search" placeholder={user.role === "admin" ? "Mã đơn, kiện, thùng, SĐT, tên" : "Mã đơn, kiện, thùng"} aria-label="Tìm kiếm" maxLength={100} style={{ maxWidth: 240 }} />
        </form>
        <div className="wh-user">
          <span className="who">{user.name} · {ROLE_VI[user.role] ?? user.role}</span>
          <LogoutButton light />
        </div>
      </header>

      {drawerOpen ? (
        <>
          <div className="wh-drawer-backdrop" onClick={() => setDrawerOpen(false)} aria-hidden="true" />
          <aside className="wh-drawer" aria-label="Menu gom hàng">
            <div className="wh-drawer-head">
              <Brand href="/ops" sub={appName(user)} />
              <button
                type="button"
                className="icon-btn"
                style={{ color: "var(--c-text)", width: "var(--tap)", height: "var(--tap)" }}
                aria-label="Đóng menu"
                onClick={() => setDrawerOpen(false)}
              >
                <Icon name="x" size={22} />
              </button>
            </div>
            <div className="wh-drawer-user">
              <strong>{user.name}</strong>
              <span>{ROLE_VI[user.role] ?? user.role}{user.agency ? ` · Đại lý ${user.agency}` : ""}</span>
            </div>
            <nav className="nav" aria-label="Tất cả mục gom hàng">
              <div className="nav-title">Vận hành</div>
              {opsItems.map((i) => (
                <Link key={i.href} href={i.href} className="nav-link" aria-current={active(i.href) ? "page" : undefined} onClick={() => setDrawerOpen(false)}>
                  <Icon name={i.icon} size={20} />{i.label}<Pending />
                </Link>
              ))}
              {manageItems.length > 0 ? (
                <>
                  <div className="nav-title">Quản lý &amp; tài khoản</div>
                  {manageItems.map((i) => (
                    <Link key={i.href} href={i.href} className="nav-link" aria-current={active(i.href) ? "page" : undefined} onClick={() => setDrawerOpen(false)}>
                      <Icon name={i.icon} size={20} />{i.label}<Pending />
                    </Link>
                  ))}
                </>
              ) : null}
            </nav>
          </aside>
        </>
      ) : null}

      <div className="wh-body">
        <aside className="wh-side" aria-label="Menu gom hàng">
          <nav className="nav" aria-label="Tất cả mục gom hàng">
            <div className="nav-title">Vận hành</div>
            {opsItems.filter((i) => i.href !== "/ops/scan").map((i) => (
              <Link key={i.href} href={i.href} className="nav-link" aria-current={active(i.href) ? "page" : undefined}>
                <Icon name={i.icon} size={20} />{i.label}<Pending />
              </Link>
            ))}
            {manageItems.length > 0 ? (
              <>
                <div className="nav-title">Quản lý &amp; tài khoản</div>
                {manageItems.map((i) => (
                  <Link key={i.href} href={i.href} className="nav-link" aria-current={active(i.href) ? "page" : undefined}>
                    <Icon name={i.icon} size={20} />{i.label}<Pending />
                  </Link>
                ))}
              </>
            ) : null}
          </nav>
        </aside>
        <main className="wh-main" id="main"><OfflineSyncBar userId={user.id} />{children}</main>
      </div>
      <nav className="wh-bottom" aria-label="Điều hướng nhanh" style={{ ["--cols" as string]: bottom.length }}>
        {bottom.map((i) =>
          i.href === "/ops/scan" ? (
            <Link key={i.href} href={i.href} className="scan-fab" aria-current={active(i.href) ? "page" : undefined}><span className="fab"><Icon name={i.icon} size={26} /></span>{i.label}<Pending /></Link>
          ) : (
            <Link key={i.href} href={i.href} aria-current={active(i.href) ? "page" : undefined}><Icon name={i.icon} size={22} />{i.label}<Pending /></Link>
          ),
        )}
      </nav>
    </div>
  );
}

// Shows on the tapped menu link at once while its screen loads: on a slow line the screen itself can take a moment
// (QA 17/12/2026). Always rendered and only faded in, so nothing moves.
function Pending() {
  const { pending } = useLinkStatus();
  return <span className={`nav-pending${pending ? " is-pending" : ""}`} aria-hidden="true" />;
}
