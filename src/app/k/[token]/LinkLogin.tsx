import Link from "next/link";
import { CustomerLogout, GoogleSignIn } from "@/components/c/CustomerAccount";
import { Alert, Card, CardBody, CardHead } from "@/components/ui";

// Owner decision 12/12/2026: the link opens after the customer signs in with Google; the first account to open it keeps it.
export function LinkLogin({ next, otherOwner }: { next: string; otherOwner: string | null }) {
  return (
    <Card>
      <CardHead title="Đăng nhập để mở đơn" icon="lock" as="h2" />
      <CardBody>
        <div className="stack" data-testid="customer-login">
          {otherOwner ? (
            <>
              <Alert tone="warning" title="Đơn này thuộc tài khoản Google khác">
                Đơn đã gắn với <strong className="mono">{otherOwner}</strong>. Đăng xuất rồi đăng nhập đúng tài khoản đó. Nhầm tài khoản: liên hệ đại lý.
              </Alert>
              <CustomerLogout label="Đăng xuất để đổi tài khoản" />
            </>
          ) : (
            <>
              <p className="small">Đăng nhập bằng tài khoản Google của bạn. Đơn sẽ gắn với tài khoản này: lần sau chỉ tài khoản này mở được đơn, và bạn xem lại mọi đơn ở mục &quot;Đơn của tôi&quot;.</p>
              <GoogleSignIn next={next} />
            </>
          )}
          <p className="tiny muted"><Link href="/don-cua-toi">Xem tất cả đơn của tôi</Link></p>
        </div>
      </CardBody>
    </Card>
  );
}
