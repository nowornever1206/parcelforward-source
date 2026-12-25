import Link from "next/link";
import type { ReactNode } from "react";
import { Icon } from "@/components/icons/Icon";
import { POLICY_PATH } from "@/lib/policy";
import { TERMS_PATH } from "@/lib/terms";
import { GoogleSignIn } from "./CustomerAccount";

// Customer sign-in / sign-up (owner decision 13/12/2026): one Google button, what you get, and the terms line.
export function SignInPanel({ next, note }: { next: string; note?: ReactNode }) {
  return (
    <div className="signin stack" data-testid="customer-gate">
      <div className="stack-sm">
        <h2 className="signin-title">Đăng nhập hoặc tạo tài khoản</h2>
        <p className="small muted">Dùng tài khoản Google. Lần đầu là tự tạo tài khoản, không cần mật khẩu mới.</p>
      </div>
      {note}
      <GoogleSignIn next={next} label="Tiếp tục với Google" />
      <ul className="signin-perks">
        <li><Icon name="edit" size={18} />Tạo đơn trong 5 bước</li>
        <li><Icon name="map-pin" size={18} />Theo dõi đơn mọi lúc</li>
        <li><Icon name="lock" size={18} />Thông tin của bạn được giữ kín</li>
      </ul>
      <p className="tiny muted">Khi tiếp tục, bạn đồng ý với <Link href={POLICY_PATH}>Chính sách dữ liệu</Link> và <Link href={TERMS_PATH}>Điều khoản dịch vụ</Link>.</p>
    </div>
  );
}
