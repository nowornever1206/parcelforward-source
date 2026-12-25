import type { Metadata } from "next";
import { Suspense } from "react";
import { CustomerBar } from "@/components/c/CustomerBar";
import { CustomerGate } from "@/components/c/CustomerGate";
import { OpenOrderButton } from "@/components/c/OpenOrderButton";
import { Alert, Badge, ButtonLink, Card, CardBody, CardHead, Skeleton } from "@/components/ui";
import { customerStatusText, orderStatusVi } from "@/lib/c/labels";
import { myOrders } from "@/server/c/customerAuth";
import { signedInCustomer } from "@/server/c/customerGate";
import { readDb } from "@/server/session";

export const metadata: Metadata = { title: "Đơn của tôi", robots: { index: false } };

// The customer's own page (owner decisions 12–13/12/2026): start an order, see and open their orders.
export default function MyOrdersPage({ searchParams }: PageProps<"/don-cua-toi">) {
  return (
    <Suspense fallback={<div className="pub-wrap"><Skeleton height={240} /></div>}>
      <Loader searchParams={searchParams} />
    </Suspense>
  );
}

async function Loader({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const failed = (await searchParams).gg === "loi";
  return (
    <CustomerGate page="Đơn của tôi" next="/don-cua-toi" note={failed ? <Alert tone="danger">Chưa đăng nhập được bằng Google. Thử lại.</Alert> : null}>
      <div className="pub-wrap">
        <div className="narrow stack-lg">
          <CustomerBar active="orders" />
          <Orders />
        </div>
      </div>
    </CustomerGate>
  );
}

async function Orders() {
  const me = await signedInCustomer();
  const orders = me ? await myOrders(await readDb(), me.id) : [];
  return (
    <>
      <Card>
        <CardBody>
          <div className="spread" style={{ flexWrap: "wrap", gap: 12 }}>
            <span className="stack-sm"><strong style={{ fontSize: 18 }}>Gửi hàng mới</strong><span className="small muted">5 bước, khoảng 3 phút.</span></span>
            <ButtonLink href="/tao-don" size="lg" icon="plus">Tạo đơn</ButtonLink>
          </div>
        </CardBody>
      </Card>
      <Card>
        <CardHead title={`Đơn của bạn (${orders.length})`} icon="box" as="h2" />
        <CardBody>
          {orders.length ? (
            <ul className="plain-list stack" data-testid="my-orders">
              {orders.map((o) => (
                <li key={o.code} className="spread" style={{ flexWrap: "wrap", gap: 8 }}>
                  <span className="stack-sm">
                    <span><strong className="mono">{o.code}</strong> · {o.agency}</span>
                    <span><Badge tone="info">{customerStatusText(o.status, orderStatusVi(o))}</Badge></span>
                    <span className="tiny muted">Tạo lúc {new Date(String(o.created_at)).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" })}</span>
                  </span>
                  <OpenOrderButton code={o.code} />
                </li>
              ))}
            </ul>
          ) : (
            <p className="small muted">Chưa có đơn nào. Bấm “Tạo đơn” để gửi hàng, hoặc mở link khai báo đại lý gửi bạn.</p>
          )}
        </CardBody>
      </Card>
    </>
  );
}
