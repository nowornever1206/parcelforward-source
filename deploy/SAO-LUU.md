# Sao lưu và khôi phục (D3)

## Bản cài trên PostgreSQL (từ unit 11, cách cài hiện nay)

- Mỗi đêm 03:15 `backup.sh` chạy `pg_dump` (bằng tài khoản chủ bảng `pf_owner`) và **khóa ngay khi ghi** bằng
  `BACKUP_PUBLIC_KEY`: tệp `pg-NĂMTHÁNGNGÀY-GIỜPHÚTGIÂY.dump.enc` trong `/var/lib/consolidation/backups` (chỉ ứng dụng
  đọc được, quyền 0600). Bản chưa khóa không bao giờ nằm trên đĩa. Giữ `BACKUP_KEEP` bản (mặc định 14).
- Ảnh/video, chép ra Google Drive (rclone): như các mục dưới.
- Sao lưu lỗi → `backup.service` báo lỗi, Telegram nhắn chủ (nếu đã cài, `deploy/README.md` mục 7), và `update.sh` từ chối cập nhật.

**Thử khôi phục (diễn tập, không đụng dữ liệu thật):** chép `backup-private.pem` lên VPS (vd `/root/`), rồi:
```
sudo BACKUP_PRIVATE_KEY_FILE=/root/backup-private.pem bash /opt/consolidation/deploy/restore.sh      /var/lib/consolidation/backups/pg-20261205-031500.dump.enc
```
Lệnh hỏi mật khẩu khóa, nạp bản sao lưu vào một cơ sở dữ liệu **mới** tên `parcelforward_restore_...`, rồi in **số đơn**
và **số lần giao nhận của 10 đơn mới nhất**. So với trang Đơn hàng trên máy thật (hai bên phải khớp, trừ đơn tạo sau giờ
sao lưu). Xong thì xóa bản thử theo lệnh nó in ra, và **xóa** `backup-private.pem` khỏi máy chủ.
Thêm thư mục ảnh làm tham số thứ hai để thử cả ảnh (ra thư mục mới `media.restore-...`).

**Khôi phục thật (mất dữ liệu, máy hỏng):** cùng lệnh, thêm `--promote` ở cuối. Lệnh dừng ứng dụng, đổi tên cơ sở dữ liệu
đang chạy thành `parcelforward_before_...` (giữ lại, không xóa), đưa bản khôi phục vào chỗ, khởi động lại.
Có tham số ảnh thì thư mục ảnh cũ được đổi tên `media.before-...` và ảnh được đưa lại.

Muốn xem trước lệnh sẽ làm gì: thêm `DRY_RUN=1` trước `bash`.

**Máy chủ hỏng hẳn, khôi phục sang VPS mới:** (1) chạy `install.sh` trên VPS mới như lần đầu (nó tạo `/etc/consolidation.env`
với `TOTP_ENC_KEY` **mới**); (2) trước khi khôi phục, mở `/etc/consolidation.env` và **thay dòng `TOTP_ENC_KEY=` bằng dòng cũ**
đã cất cùng `backup-private.pem` (README mục 3); (3) chạy `restore.sh ... --promote` như trên. Bản sao lưu chứa mã bí mật xác
thực 2 bước **đã khóa bằng khóa cũ**: nếu để khóa mới thì mọi đăng nhập 2 bước đều hỏng, và chỉ cài lại được từng tài khoản.
Cũng ở bước (1), `install.sh` hỏi `BACKUP_PUBLIC_KEY`: dán lại đúng khóa công khai cũ, để các bản sao lưu từ nay vẫn mở được bằng `backup-private.pem` cũ.

## Bản cài cũ (PGlite, trước unit 11): chỉ để tham khảo

Phần dưới (đến hết "Thử khôi phục") dành cho máy còn chạy PGlite, với tệp `pg-....tar.gz(.enc)`. Máy đã chuyển sang PostgreSQL
dùng phần trên: tệp là `pg-....dump.enc`, giờ chạy là 03:15 (không phải 02:30), tạo chủ hệ thống bằng `create-owner.sh`.

## Cách hoạt động

- Mỗi đêm lúc 02:30, `backup.timer` chạy `backup.sh`.
- `backup.sh` gọi ứng dụng đang chạy (`POST /api/c-backup`, kèm mã bí mật `BACKUP_SECRET`). Chính ứng dụng
  chụp lại cơ sở dữ liệu và ghi tệp `pg-NĂMTHÁNGNGÀY-GIỜPHÚTGIÂY.tar.gz` vào `BACKUP_DIR`.
  - Vì sao không chép thẳng thư mục dữ liệu: cơ sở dữ liệu (PGlite) chỉ cho **một** chương trình mở thư mục
    dữ liệu; chép file khi ứng dụng đang ghi có thể ra bản hỏng. Chụp từ bên trong ứng dụng thì bản sao luôn
    nhất quán và **không phải dừng dịch vụ**.
- Cơ sở dữ liệu: giữ **14 bản mới nhất** (đổi bằng `BACKUP_KEEP`), bản cũ hơn tự xóa.
- Nếu đặt `MEDIA_DIR`, ảnh/video được sao lưu vào thư mục `BACKUP_DIR/media` theo kiểu **bản chép song song**,
  không nén lại cả kho mỗi đêm:
  - mỗi ảnh chỉ được chép (và khóa) **một lần**, đêm đầu tiên sau khi chụp;
  - ảnh đã rời kho (quá hạn lưu, hoặc bị xóa theo yêu cầu khách) còn giữ thêm `BACKUP_KEEP` ngày (phòng xóa
    nhầm), rồi tự xóa khỏi bản sao lưu;
  - vì vậy bản sao lưu ảnh chỉ lớn cỡ kho ảnh (khoảng 18 GB với 100 đơn/ngày), không phải 14 lần như cách cũ.
  - **Tự dừng khi kho ảnh trống bất thường:** nếu `MEDIA_DIR` trống, hoặc quá nửa số ảnh đã sao lưu biến mất cùng
    một đêm (ổ chưa gắn, thư mục bị xóa), lần sao lưu ảnh **dừng lại và không đụng gì** vào bản sao lưu; bản cơ sở
    dữ liệu vẫn được sao lưu và chép ra ngoài, còn `backup.service` báo lỗi (xem `journalctl -u backup.service`).
    Kiểm tra ổ ảnh rồi chạy lại. Nếu đúng là đã xóa có chủ ý: chạy một lần với `BACKUP_MEDIA_FORCE=1`.
  - Trước 20/11/2026 cách cũ ghi `media-....tar.gz` mỗi đêm: nếu còn các tệp đó thì xóa tay được.

## Cài đặt (một lần)

1. Trong file môi trường của ứng dụng (ví dụ `/etc/consolidation.env`) thêm:
   ```
   BACKUP_SECRET=<chuỗi ngẫu nhiên, ít nhất 16 ký tự>   # tạo bằng: openssl rand -hex 24
   BACKUP_DIR=/var/lib/consolidation/backups
   MEDIA_DIR=/var/lib/consolidation/media
   ```
   Khởi động lại ứng dụng để nó đọc `BACKUP_SECRET`. Không có biến này thì đường sao lưu bị tắt.
2. Chép `backup.service` và `backup.timer` vào `/etc/systemd/system/`, rồi:
   ```
   sudo systemctl daemon-reload
   sudo systemctl enable --now backup.timer
   ```
3. Chạy thử ngay: `sudo systemctl start backup.service` rồi `ls -l /var/lib/consolidation/backups`.
   Xem lỗi: `journalctl -u backup.service -n 50`.

**Nên** chép thư mục sao lưu sang nơi khác (máy khác, ổ khác, dịch vụ lưu trữ) — nếu máy chủ hỏng hẳn
thì bản sao lưu nằm trên cùng máy cũng mất.

## Khóa sao lưu: chỉ chủ hệ thống mở được (nên bật)

Không bật thì tệp sao lưu chứa nguyên tên, SĐT, địa chỉ khách: ai vào được máy chủ (bên IT, nhà cung cấp
VPS) chép đi là đọc được. Bật khóa thì máy chủ chỉ giữ **khóa công khai**: nó khóa được tệp nhưng **không
mở được**. Khóa riêng nằm trên máy của chủ hệ thống, có mật khẩu riêng.

1. Trên **máy tính của chủ hệ thống** (không làm trên máy chủ), trong thư mục mã nguồn:
   ```
   node scripts/backup-key.mjs keygen D:\khoa-sao-luu
   ```
   Nhập mật khẩu khóa (ít nhất 12 ký tự). Ra 2 tệp:
   - `backup-private.pem`: **giữ kỹ**, chép thêm 1 bản ra USB cất riêng. Mất tệp này hoặc quên mật khẩu
     thì **không mở được bản sao lưu nào**, kể cả người viết phần mềm.
   - `backup-public.txt`: một dòng, không bí mật.
2. Trên máy chủ, thêm vào `/etc/consolidation.env` rồi khởi động lại ứng dụng:
   ```
   BACKUP_PUBLIC_KEY=<dán nguyên dòng trong backup-public.txt>
   ```
3. Chạy thử `sudo systemctl start backup.service`: tệp mới có đuôi `.enc` (`pg-....tar.gz.enc`, và trong
   `backups/media/` mỗi ảnh là một tệp `....jpg.enc`). Tệp chưa khóa không còn được ghi ra đĩa nữa: bản cơ sở
   dữ liệu cũ không có `.enc` thì xóa tay; ảnh chưa khóa trong `backups/media/` tự xóa sau `BACKUP_KEEP` ngày.

**Chép ra ngoài máy chủ (ví dụ Google Drive của chủ hệ thống)**, chỉ chép tệp đã khóa:
1. Cài `rclone` trên máy chủ, chủ hệ thống tự đăng nhập Google một lần:
   `sudo -u consolidation rclone config` → tạo remote tên `drive` (loại Google Drive).
2. Thêm `BACKUP_RCLONE_REMOTE=drive:sao-luu-consolidation` vào `/etc/consolidation.env`.
Mỗi đêm sau khi sao lưu, các tệp `.enc` mới được chép lên. Lộ thư mục Drive cũng không đọc được gì.
Drive không đầy dần: bản cơ sở dữ liệu cũ hơn `BACKUP_KEEP` ngày bị xóa trên Drive, thư mục `media` trên Drive
luôn giống `backups/media` trên máy chủ (chỉ chép ảnh mới, xóa ảnh đã hết hạn, không để trong thùng rác Drive).
Dung lượng Drive cần: cỡ kho ảnh cộng vài GB (khoảng 20 GB với 100 đơn/ngày: gói 15 GB miễn phí **không đủ**).
Lưu ý: người có quyền quản trị máy chủ vẫn dùng được kết nối Drive này để **chép lên**/**xóa** tệp trong
thư mục đó; nên dùng một tài khoản Google/thư mục riêng chỉ để sao lưu.

**Giới hạn:** khóa sao lưu không che được dữ liệu **đang chạy** trong ứng dụng; người có toàn quyền máy chủ
vẫn có thể đọc cơ sở dữ liệu đang chạy. Chủ hệ thống nên tự giữ mật khẩu VPS và bật xác thực 2 bước.

**Khôi phục bản đã khóa:** chép `backup-private.pem` lên máy chủ (vào thư mục chỉ root đọc được), rồi:
```
sudo BACKUP_PRIVATE_KEY_FILE=/root/backup-private.pem /opt/consolidation/deploy/restore.sh \
     /var/lib/consolidation/backups/pg-....tar.gz.enc [/var/lib/consolidation/backups/media]
```
Lệnh hỏi mật khẩu khóa (một lần cho cơ sở dữ liệu, một lần cho ảnh). Xong thì **xóa** `backup-private.pem` khỏi máy chủ. Mở tệp trên máy riêng:
`node scripts/backup-key.mjs decrypt <tệp.enc> <tệp-ra.tar.gz> backup-private.pem`.

## Khôi phục

```
sudo /opt/consolidation/deploy/restore.sh /var/lib/consolidation/backups/pg-20261118-023000.tar.gz \
     [/var/lib/consolidation/backups/media]
```
Tham số thứ hai là thư mục sao lưu ảnh (hoặc tệp `media-....tar.gz` của cách cũ). Ảnh đã rời kho trước lần
sao lưu cuối không được đưa lại; nếu lần sao lưu cuối chạy lúc kho ảnh đã mất (ảnh bị đánh dấu "đã rời kho" nhầm),
thêm `RESTORE_INCLUDE_GONE=1` trước lệnh để đưa lại cả những ảnh đó.

Lệnh này: dừng dịch vụ → nạp bản sao lưu vào một thư mục **mới** → đổi tên thư mục cũ thành
`...before-<thời gian>` (không xóa gì) → đưa thư mục mới vào chỗ → khởi động lại dịch vụ.
Kiểm tra xong, nếu ổn thì mới tự xóa thư mục `...before-...`.

## Thử khôi phục (nên làm một lần sau khi cài, và vài tháng một lần)

1. Trên **máy khác** (hoặc thư mục khác), chạy:
   `node scripts/restore.mjs pg-....tar.gz /tmp/thu-khoi-phuc`
2. Chạy ứng dụng với `DATA_DIR=/tmp/thu-khoi-phuc`, đăng nhập bằng tài khoản chủ, so số đơn với máy thật.

Việc này cũng được kiểm tra tự động trong `tests/integration/backup-restore.test.ts`
(tạo dữ liệu → sao lưu → khôi phục vào thư mục mới → số đơn khớp, đăng nhập được).

## Tạo tài khoản chủ hệ thống lần đầu (D4)

Trên bản cài PostgreSQL (hiện nay), ứng dụng **không cần dừng**:
```
sudo bash /opt/consolidation/deploy/create-owner.sh
```
Script tự đọc `DATABASE_URL_OWNER` trong `/etc/consolidation.env`. **Đừng** chạy `npm run create-owner` với `DATA_DIR=...` thay cho
nó: lệnh đó không đọc tệp môi trường nên rơi về PGlite, và trên máy đã chuyển từ PGlite (thư mục `pg` cũ vẫn còn) tài khoản sẽ bị
tạo nhầm vào thư mục cũ rồi không đăng nhập được. Quên mật khẩu hoặc mất điện thoại của chủ: thêm `--reset`; thêm chủ thứ hai: `--force-additional`.

Lệnh hỏi email, tên, mật khẩu (gõ hai lần, không hiện trên màn hình, ít nhất 10 ký tự). Mật khẩu không được
lưu ở đâu ngoài dạng mã hóa một chiều. Nếu đã có chủ hệ thống, lệnh từ chối.

*Máy còn chạy PGlite (cũ):* dừng ứng dụng (đã chạy ít nhất một lần), rồi
`sudo -u consolidation DATA_DIR=/var/lib/consolidation/pg npm run create-owner`, rồi khởi động lại.
