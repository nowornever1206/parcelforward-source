# Cài đặt lên máy chủ (VPS Ubuntu) — từng bước

Dành cho người không chuyên. Mất khoảng 30 phút. Làm lần lượt từ trên xuống.

## 1. Chuẩn bị
- Một VPS trong nước chạy **Ubuntu 24.04** (không dùng 22.04), tối thiểu 2 vCPU, 4 GB RAM, 80 GB ổ đĩa.
- Một **tên miền** (vd: `app.congty.vn`). Vào trang quản lý tên miền, tạo bản ghi **A** trỏ về **địa chỉ IP** của VPS. Chờ 5–30 phút cho bản ghi có hiệu lực.
- Trên máy tính của bạn: mở Terminal (Windows: PowerShell).
- **Khóa sao lưu** (làm trên máy của bạn, KHÔNG làm trên VPS), trong thư mục mã nguồn:
  ```
  node scripts/backup-key.mjs keygen D:\khoa-sao-luu
  ```
  Đặt mật khẩu khóa (ít nhất 12 ký tự). Ra 2 tệp: `backup-private.pem` (**giữ kỹ**, chép thêm 1 bản ra USB) và
  `backup-public.txt` (một dòng, sẽ dán vào bước 3). Chi tiết: `deploy/SAO-LUU.md`.
  Không có khóa này thì ứng dụng **không chịu chạy** (để không bao giờ có bản sao lưu chưa khóa).

## 2. Đăng nhập vào VPS
```
ssh root@IP_CUA_VPS
```
(nhà cung cấp gửi mật khẩu/khoá qua email).

## 3. Lấy mã nguồn và chạy cài đặt
Cách A — có kho Git:
```
apt-get update && apt-get install -y git
git clone <ĐỊA_CHỈ_KHO> /root/app && cd /root/app
sudo REPO_URL=<ĐỊA_CHỈ_KHO> bash deploy/install.sh
```
Cách B — chép thư mục mã nguồn lên VPS (vd bằng WinSCP) vào `/root/app`, rồi:
```
cd /root/app && sudo bash deploy/install.sh
```
Kịch bản hỏi hai điều:
1. **Tên miền**: gõ vd `app.congty.vn` rồi Enter.
2. **BACKUP_PUBLIC_KEY**: mở `backup-public.txt` trên máy bạn, chép **nguyên một dòng**, dán vào, Enter.

Phần còn lại tự chạy. Kịch bản làm gì:
- Cài Node.js, Caddy (tự cấp HTTPS miễn phí), **PostgreSQL 16** (cơ sở dữ liệu, chỉ nghe trong máy, không mở ra Internet), rclone; tường lửa chỉ mở cổng 22, 80, 443.
- Tạo cơ sở dữ liệu `parcelforward` với hai tài khoản: `pf_owner` (chủ bảng, dùng để nâng cấp và sao lưu) và `pf_app` (ứng dụng dùng hằng ngày, chỉ đọc/ghi dữ liệu, bị giới hạn theo đại lý). Mật khẩu sinh ngẫu nhiên, **không hiện ra màn hình**, chỉ nằm trong tệp cấu hình.
- Mã nằm ở `/opt/consolidation`; **dữ liệu** (ảnh, video, bản sao lưu) ở `/var/lib/consolidation`, cơ sở dữ liệu trong PostgreSQL — tách khỏi mã. Cập nhật không bao giờ xóa chúng.
- Tạo `/etc/consolidation.env` với các khóa bí mật sinh ngẫu nhiên (kể cả `TOTP_ENC_KEY` dùng cho mã xác thực 2 bước). **Không gửi tệp này cho ai.** Nên chép riêng dòng `TOTP_ENC_KEY=...` cất cùng `backup-private.pem` (mất khóa này thì mọi người phải cài lại xác thực 2 bước).
- Chạy ứng dụng như dịch vụ tự khởi động lại khi lỗi hoặc khi máy khởi động lại.
- Mỗi đêm 02:30 dọn ảnh/video quá hạn, 03:15 sao lưu; mỗi 15 phút quét đơn trễ hạn và kiểm tra ổ đĩa.

Chạy lại kịch bản nhiều lần không sao — không mất dữ liệu, không đổi khóa bí mật, không đổi mật khẩu cơ sở dữ liệu.
Muốn xem trước kịch bản sẽ làm gì mà không đổi gì: `DRY_RUN=1 bash deploy/install.sh`.

## 4. Kiểm tra
- Mở `https://app.congty.vn` trên điện thoại. Có ổ khoá = HTTPS đã chạy.
- Trên VPS: `systemctl status consolidation` (phải thấy `active (running)`).
- `curl http://127.0.0.1:3000/api/health` trả `{"ok":true}`.
- Nếu ứng dụng không lên: `journalctl -u consolidation -n 30`. Dòng `Refusing to start in production: missing ...` ghi **tên** biến còn thiếu trong `/etc/consolidation.env` (không bao giờ ghi giá trị). Thêm biến đó rồi `sudo systemctl restart consolidation`.

## 5. Chuyển dữ liệu cũ sang (chỉ khi đã có dữ liệu trước đó)
Làm **trước** khi tạo tài khoản chủ ở bước 6 (lệnh từ chối chép đè lên cơ sở dữ liệu đã có tài khoản hoặc đơn).
- Từ bản cài cũ trên chính VPS này (dữ liệu PGlite ở `/var/lib/consolidation/pg`; `install.sh` sẽ nhắc nếu thấy):
  ```
  sudo bash /opt/consolidation/deploy/move-to-postgres.sh /var/lib/consolidation/pg
  ```
- Từ Supabase (bản chạy thử): trên trang Supabase → Project Settings → Database → Connection string (URI), rồi:
  ```
  sudo bash /opt/consolidation/deploy/move-to-postgres.sh supabase
  ```
  Dán chuỗi kết nối khi được hỏi (không hiện khi dán). Nếu báo lỗi chứng chỉ SSL, thêm `?sslmode=no-verify` vào cuối chuỗi.
  Ảnh/video của bản Supabase nằm ở Vercel Blob, không được chép sang.

Lệnh tự: sao lưu cơ sở dữ liệu mới → dừng ứng dụng → chép từng bảng → **so số dòng từng bảng** (dòng `OK` hoặc `KHÁC`) và số đơn → khởi động lại. Dữ liệu cũ không bị đổi. Có dòng `KHÁC` thì dừng lại, đừng dùng, chụp màn hình gửi người hỗ trợ.

## 6. Tạo tài khoản chủ hệ thống (lần đầu)
```
sudo bash /opt/consolidation/deploy/create-owner.sh
```
Hỏi email, tên, mật khẩu (gõ hai lần, không hiện). Đăng nhập `https://app.congty.vn` → trang đầu tiên bắt bật **xác thực 2 bước** (ứng dụng Google Authenticator hoặc tương tự).
Quên mật khẩu/mất điện thoại của chủ: `sudo bash /opt/consolidation/deploy/create-owner.sh --reset`.

## 7. Cảnh báo về điện thoại (nên làm)
**Telegram** (miễn phí): báo khi sao lưu lỗi, ổ đĩa đầy trên 80 %, cập nhật lỗi, đơn trễ hạn, tài khoản bị khóa vì sai mật khẩu nhiều lần, chủ đăng nhập từ nơi mới, mỗi lần xuất dữ liệu.
1. Trong Telegram, nhắn `@BotFather` → `/newbot` → đặt tên → nhận **token** (dạng `123456:ABC...`).
2. Nhắn một tin bất kỳ cho bot vừa tạo. Mở trên trình duyệt `https://api.telegram.org/bot<TOKEN>/getUpdates`, tìm `"chat":{"id":` → số đó là **chat id**.
3. Trên VPS: `sudo nano /etc/consolidation.env`, thêm hai dòng:
   ```
   TELEGRAM_BOT_TOKEN=<token>
   TELEGRAM_CHAT_ID=<chat id>
   ```
   Lưu (Ctrl+O, Enter, Ctrl+X), rồi `sudo systemctl restart consolidation`.
4. Thử: `sudo bash -c 'set -a; . /etc/consolidation.env; bash /opt/consolidation/deploy/notify.sh send "Thử cảnh báo"'` → điện thoại nhận tin.

**Theo dõi máy chủ sập** (miễn phí): tạo tài khoản UptimeRobot (hoặc Better Stack), thêm monitor loại **Keyword** với
địa chỉ `https://app.congty.vn/api/health`, từ khóa `"ok":true`, kiểm tra mỗi 1–5 phút, cảnh báo về email/ứng dụng điện thoại
(hoặc Telegram của họ). Máy chủ sập thì chính máy chủ không gửi được gì, nên phải có dịch vụ bên ngoài này.

## 8. Sao lưu: kiểm tra một lần
```
sudo systemctl start backup.service && ls -l /var/lib/consolidation/backups
```
Phải thấy tệp `pg-....dump.enc` mới. Chép ra ngoài máy chủ (Google Drive) và **thử khôi phục**: xem `deploy/SAO-LUU.md`.
Nên thử khôi phục trước khi dùng thật và mỗi tháng một lần.

## 9. Cập nhật bản mới
```
sudo bash /opt/consolidation/deploy/update.sh
```
Lệnh tự sao lưu trước (sao lưu lỗi thì **dừng, không cập nhật**), lấy mã mới, build, khởi động lại; bản mới không lên thì tự quay về bản cũ và báo Telegram.
(chỉ dùng khi cài theo Cách A. Cách B: chép mã mới vào `/root/app` rồi chạy lại `install.sh`.)
Bản cài cũ (trước khi có PostgreSQL): chạy lại `install.sh` một lần, rồi bước 5.

**Gợi ý xếp thùng (tuỳ chọn, làm một lần):** tính năng này chạy bằng một chương trình Rust nhỏ trong thư mục `packer/`.
Cài Rust cho tài khoản chạy ứng dụng, lần cập nhật sau sẽ tự build:
```
sudo -u consolidation -H sh -c 'curl --proto "=https" --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal'
```
Chưa cài thì mọi thứ khác vẫn chạy; nút "Gợi ý xếp thùng" báo "Chưa gợi ý được".

## 10. Dùng Cloudflare (tuỳ chọn)
Nếu bật đám mây cam của Cloudflare cho tên miền: thêm `CLIENT_IP_HEADER=cf-connecting-ip` vào `/etc/consolidation.env`
và chỉ cho địa chỉ của Cloudflare (https://www.cloudflare.com/ips/) vào cổng 80/443 bằng `ufw`. Không làm thì ứng dụng
đếm số lần đăng nhập sai theo địa chỉ của Cloudflare (khóa nhầm cả nhiều người). Không bật Cloudflare thì không cần làm gì.

## 11. Lệnh hay dùng
| Việc | Lệnh |
|---|---|
| Xem nhật ký trực tiếp | `journalctl -u consolidation -f` |
| Khởi động lại | `sudo systemctl restart consolidation` |
| Sao lưu ngay | `sudo systemctl start backup.service` |
| Xem lỗi sao lưu | `journalctl -u backup.service -n 50` |
| Chạy dọn tệp ngay | `sudo systemctl start purge-media.service` |
| Xem lịch chạy | `systemctl list-timers` |
| Dung lượng ổ đĩa | `df -h /var/lib/consolidation` |
| Trạng thái cơ sở dữ liệu | `systemctl status postgresql` |

## 12. Gặp lỗi
- **Không ra HTTPS**: kiểm tra tên miền đã trỏ đúng IP (`ping app.congty.vn`), rồi `journalctl -u caddy -n 50`.
- **Trang báo 502**: ứng dụng chưa chạy, xem `journalctl -u consolidation -n 100` (thiếu biến môi trường thì dòng đầu ghi tên biến).
- **Lỗi kết nối cơ sở dữ liệu**: `systemctl status postgresql`; khởi động lại `sudo systemctl restart postgresql`.
- Sao lưu và khôi phục: `deploy/SAO-LUU.md`.
