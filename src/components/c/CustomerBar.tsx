import Link from "next/link";
import { customerDisplayName } from "@/server/c/customerAuth";
import { signedInCustomer } from "@/server/c/customerGate";
import { CustomerLogout } from "./CustomerAccount";

// The customer area's header (owner decision 13/12/2026): who is signed in, by the name on their Google account,
// and the three things a customer does. Nothing for a visitor who is not signed in.
export async function CustomerBar({ active }: { active?: "orders" | "new" | "track" }) {
  const me = await signedInCustomer();
  if (!me) return null;
  const name = customerDisplayName(me);
  const tabs = [
    { id: "orders", href: "/don-cua-toi", label: "Đơn của tôi" },
    { id: "new", href: "/tao-don", label: "Tạo đơn" },
    { id: "track", href: "/track", label: "Tra cứu đơn" },
  ] as const;
  return (
    <div className="card card-pad stack" data-testid="customer-bar">
      <div className="cust-bar">
        <span className="cust-avatar" aria-hidden="true">{name.trim().charAt(0).toUpperCase()}</span>
        <span className="cust-hello">
          <strong data-testid="customer-name">Xin chào, {name}</strong>
          <span className="tiny muted">{me.email}</span>
        </span>
        <CustomerLogout />
      </div>
      <nav className="cust-nav" aria-label="Khu vực khách hàng">
        {tabs.map((t) => <Link key={t.id} href={t.href} className="chip" aria-current={active === t.id ? "page" : undefined}>{t.label}</Link>)}
      </nav>
    </div>
  );
}
