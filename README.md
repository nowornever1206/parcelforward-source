# ParcelForward — gửi hàng quốc tế & quản lý kho

Web app cho dịch vụ gửi hàng quốc tế từ Việt Nam: khách tạo đơn và nhận báo giá ước tính, kho nhận/kiểm/đo/đóng gói và **quay video ngay trên app** gắn vào đơn, admin quản lý giá, đơn, thanh toán, sự cố, nhân viên và khách.

Stack: Next.js 16 + React 19 + TypeScript. Dữ liệu: **PGlite** (PostgreSQL chạy ngay trong dự án, không cần Docker) cho tới khi chuyển sang Supabase. Ảnh/video lưu trên đĩa (`.data/media`), chỉ xem qua máy chủ sau khi kiểm quyền.

## Chạy trên máy

```bash
npm install
cp .env.example .env.local   # sửa tài khoản khởi tạo trước khi dùng thật
npm run dev                  # http://localhost:3000
```

Lần chạy đầu, hệ thống tự tạo cơ sở dữ liệu trong `.data/pg`, cấu hình mẫu (6 nước, bảng giá **mẫu**, nhóm sản phẩm) và hai tài khoản theo `SEED_*` trong `.env.local`. Đăng nhập ở `/login`; admin đổi giá thật ở **Giá cước & danh mục** và nhập địa chỉ kho, hướng dẫn thanh toán ở **Cài đặt**.

Chỉ chạy **một** máy chủ Next cho mỗi thư mục dữ liệu (PGlite một tiến trình). Muốn làm lại từ đầu: dừng máy chủ rồi xóa thư mục `.data`.

Quay video và quét QR bằng camera cần trang chạy qua HTTPS (hoặc `localhost`). Trên điện thoại trong mạng LAN, dùng HTTPS hoặc nút "Chọn video có sẵn" / nhập mã tay.

## Kiểm tra

```bash
npm run lint
npx tsc --noEmit
npm test           # unit + tích hợp trên PostgreSQL thật (PGlite trong bộ nhớ)
npm run test:e2e   # build production, DB trống riêng (.data/e2e), luồng đầy đủ trên 4 thiết bị
```

## Tài liệu

- `docs/TASK-04-PRODUCT-OWNER-DECISION-WORKSHOP.md` — các quyết định đã duyệt
- `docs/TASK-05-TECHNICAL-ARCHITECTURE.md` — kiến trúc
- `docs/UI-PREVIEW-NOTES.md` — màn hình và các lựa chọn giao diện
- `plans/261116-real-end-to-end-mvp/plan.md` — kế hoạch "chạy thật từ đầu tới cuối"
