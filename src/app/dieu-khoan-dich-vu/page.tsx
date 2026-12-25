import type { Metadata } from "next";
import Link from "next/link";
import { PROHIBITED_GOODS, SPECIAL_GOODS } from "@/lib/c/goods";
import { POLICY_PATH } from "@/lib/policy";
import { TERMS_VERSION_LABEL } from "@/lib/terms";

export const metadata: Metadata = { title: "Điều khoản dịch vụ gửi hàng" };

// Plan 09 R5: plain-language draft. Bracketed values are filled in by the business once the lawyer has
// reviewed the text; until then the page says it is a draft.
export default function TermsPage() {
  return (
    <main className="pub-wrap narrow stack-lg" id="main" style={{ overflowWrap: "anywhere" }}>
      <div className="stack-sm">
        <h1>Điều khoản dịch vụ gửi hàng</h1>
        <p className="small muted" data-testid="terms-version">{TERMS_VERSION_LABEL}</p>
        <p>Khi bấm <strong>Đồng ý báo giá</strong>, bạn đồng ý các điều dưới đây với <strong>[Tên doanh nghiệp]</strong> và đại lý nhận đơn của bạn.</p>
      </div>

      <section className="stack-sm">
        <h2>1. Giá cước</h2>
        <ul>
          <li>Giá hiện lúc khai chỉ là <strong>tạm tính</strong> theo cân bạn khai. Giá chính thức là giá đại lý báo và bạn bấm đồng ý.</li>
          <li>Nếu kho cân hoặc đếm thực tế khác bạn khai, đại lý báo lại và chỉ đổi giá khi bạn đồng ý.</li>
          <li>Cước tính theo cân thực hoặc cân quy đổi thể tích, lấy số lớn hơn.</li>
        </ul>
      </section>

      <section className="stack-sm">
        <h2>2. Khai báo và kiểm hàng</h2>
        <ul>
          <li>Bạn khai đúng và đủ nội dung hàng gửi. Nhân viên có quyền mở kiểm tra thực tế và chụp ảnh trước khi niêm phong.</li>
          <li>Hàng cấm không nhận: {PROHIBITED_GOODS.join("; ")}.</li>
          <li>Hàng có điều kiện ({SPECIAL_GOODS.filter((g) => g.key !== "other").map((g) => g.label.toLowerCase()).join("; ")}) phải đóng gói theo hướng dẫn trong form khai.</li>
          <li>Hàng khai sai hoặc không đạt điều kiện có thể bị từ chối, trả lại người gửi, bạn chịu cước chiều về.</li>
        </ul>
      </section>

      <section className="stack-sm">
        <h2>3. Trách nhiệm khi mất hoặc hư hàng</h2>
        <ul>
          <li>Mức bồi thường tối đa: <strong>[X] lần cước</strong> hoặc <strong>[Y] đồng</strong> mỗi đơn, theo số nào thấp hơn, trừ khi bạn mua bảo hiểm hàng hóa.</li>
          <li>Không bồi thường khi: hàng cấm, khai sai, đóng gói không đạt hướng dẫn, hư hỏng do bản chất hàng, hoặc lý do bất khả kháng.</li>
          <li>Bằng chứng dùng để đối chiếu: ảnh bạn chụp, ảnh kiểm tại kho, video đóng thùng, ảnh niêm phong và nhật ký bàn giao trong ứng dụng.</li>
        </ul>
      </section>

      <section className="stack-sm">
        <h2>4. Khiếu nại</h2>
        <ul>
          <li>Hạn khiếu nại: <strong>[Z] ngày</strong> kể từ ngày giao hàng (hoặc ngày dự kiến giao, nếu hàng chưa tới).</li>
          <li>Gửi khiếu nại qua đại lý nhận đơn, kèm mã đơn. Đại lý trả lời trong <strong>[N] ngày làm việc</strong>.</li>
        </ul>
      </section>

      <section className="stack-sm">
        <h2>5. Người nhận từ chối nhận hàng</h2>
        <ul>
          <li>Hàng được giữ tại điểm trung chuyển tối đa <strong>[M] ngày</strong> để liên hệ lại, sau đó trả về người gửi.</li>
          <li>Người gửi trả cước chiều về và phí lưu kho (nếu có). Tiền thu hộ không thu được thì không chuyển.</li>
        </ul>
      </section>

      <section className="stack-sm">
        <h2>6. Thu hộ</h2>
        <p>Ứng dụng chỉ ghi sổ ai đang giữ tiền thu hộ. Tiền được chuyển qua tài khoản ngân hàng của doanh nghiệp và đại lý, không qua ví trong ứng dụng.</p>
      </section>

      <p className="small">Dữ liệu cá nhân của bạn được xử lý theo <Link href={POLICY_PATH}>Chính sách xử lý dữ liệu cá nhân</Link>.</p>
    </main>
  );
}
