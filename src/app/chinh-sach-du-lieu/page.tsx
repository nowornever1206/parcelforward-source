import type { Metadata } from "next";
import { POLICY_VERSION_LABEL } from "@/lib/policy";

export const metadata: Metadata = { title: "Chính sách xử lý dữ liệu cá nhân" };

// C1 (plan 07): plain-language draft of the data-processing policy. Static, public, no company details:
// the bracketed placeholders are filled in by the business once the lawyer has reviewed the text.
export default function PolicyPage() {
  return (
    <main className="pub-wrap narrow stack-lg" id="main" style={{ overflowWrap: "anywhere" }}>
      <div className="stack-sm">
        <h1>Chính sách xử lý dữ liệu cá nhân</h1>
        <p className="small muted" data-testid="policy-version">{POLICY_VERSION_LABEL}</p>
        <p>
          Chính sách này áp dụng cho ứng dụng gom hàng do <strong>[Tên doanh nghiệp]</strong> (gọi là “chúng tôi”) vận hành
          cùng các đại lý nhận hàng. Chúng tôi viết ngắn gọn để bạn hiểu: thu gì, để làm gì, ai được xem, giữ bao lâu và bạn có quyền gì.
        </p>
      </div>

      <section className="stack-sm">
        <h2>1. Chúng tôi giữ những dữ liệu nào</h2>
        <ul>
          <li><strong>Người gửi</strong>: họ tên, số điện thoại, địa chỉ lấy hàng.</li>
          <li><strong>Người nhận</strong>: họ tên, số điện thoại, địa chỉ nhận hàng.</li>
          <li><strong>Hàng gửi</strong>: số kiện, cân nặng, tên món hàng, ghi chú, tiền thu hộ (nếu có).</li>
          <li><strong>Ảnh và video</strong>: ảnh kiện hàng, ảnh niêm phong, video đóng gói tại kho. Ảnh có thể vô tình có mặt người hoặc giấy tờ.</li>
          <li><strong>Nhân viên</strong>: tài khoản đăng nhập và nhật ký thao tác (ai làm gì, lúc nào).</li>
          <li><strong>Tiền</strong>: cước, thu hộ và công nợ gắn với đơn.</li>
        </ul>
        <p>
          Ứng dụng <strong>không</strong> thu vị trí GPS của bạn và <strong>không</strong> dùng nhận diện khuôn mặt.
          Video chỉ quay bàn đóng gói và kiện hàng để làm bằng chứng.
        </p>
      </section>

      <section className="stack-sm">
        <h2>2. Dùng để làm gì</h2>
        <ul>
          <li>Nhận, gom, vận chuyển và giao hàng cho người nhận.</li>
          <li>Đối chiếu khi có sai lệch, hư hỏng hoặc thất lạc.</li>
          <li>Tính cước, thu hộ và đối soát tiền.</li>
          <li>Thực hiện nghĩa vụ theo quy định pháp luật.</li>
        </ul>
        <p>Chúng tôi không dùng dữ liệu của bạn để quảng cáo và không bán cho ai. Muốn dùng cho mục đích khác, chúng tôi phải hỏi bạn trước.</p>
      </section>

      <section className="stack-sm">
        <h2>3. Ai được xem</h2>
        <ul>
          <li><strong>Đại lý nhận đơn của bạn</strong>: xem thông tin người gửi, người nhận và hàng gửi. Đại lý khác không xem được.</li>
          <li><strong>Kho gom hàng</strong>: xem những gì cần để kiểm, đóng thùng và xếp chuyến.</li>
          <li><strong>Đối tác giao hàng</strong>: chỉ thấy thông tin người nhận để giao. Đối tác không thấy tên, số điện thoại người gửi và tên đại lý (giao hàng ẩn danh).</li>
          <li><strong>Cơ quan nhà nước</strong>: khi pháp luật yêu cầu.</li>
        </ul>
        <p>Ảnh và video chỉ người có quyền mới xem được, và mỗi lần xem đều được ghi nhật ký.</p>
      </section>

      <section className="stack-sm">
        <h2>4. Giữ trong bao lâu</h2>
        <ul>
          <li>Ảnh và video của đơn đã giao: tự xóa sau một số ngày do doanh nghiệp cài đặt, mặc định <strong>90 ngày</strong>. Đơn đang có sự cố thì giữ lại tới khi xử lý xong.</li>
          <li>Sổ tiền (cước, thu hộ, công nợ) và nhật ký thao tác: giữ lại để đối soát và theo quy định về kế toán, thuế.</li>
          <li>Thông tin người gửi, người nhận: giữ trong thời gian cần thiết để phục vụ đơn và giải quyết khiếu nại.</li>
        </ul>
      </section>

      <section className="stack-sm">
        <h2>5. Quyền của bạn</h2>
        <p>
          Bạn có quyền xin xem, xin bản sao, sửa, xin xóa dữ liệu của mình, hoặc rút lại sự đồng ý.
          Hãy liên hệ <strong>đại lý đã nhận đơn của bạn</strong> (hoặc [Tên doanh nghiệp] qua [Số điện thoại / email liên hệ]).
          Khi xóa, tên, số điện thoại, địa chỉ được thay bằng chữ “đã xóa”; mã đơn và sổ tiền vẫn được giữ vì pháp luật yêu cầu.
        </p>
        <p>Nếu xảy ra rò rỉ dữ liệu, chúng tôi sẽ xử lý và thông báo theo đúng thời hạn pháp luật quy định.</p>
      </section>

      <section className="stack-sm">
        <h2>6. Hàng cấm gửi</h2>
        <p>Khi khai đơn, bạn cam kết không gửi hàng cấm theo Luật Bưu chính và các quy định liên quan.</p>
      </section>

      <p className="tiny muted">Đơn vị chịu trách nhiệm: [Tên doanh nghiệp], [Địa chỉ], [Mã số doanh nghiệp]. Bản nháp này chưa có giá trị cho tới khi được luật sư duyệt và công bố.</p>
    </main>
  );
}
