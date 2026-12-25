#!/usr/bin/env bash
# Chuyển dữ liệu cũ sang PostgreSQL trên VPS (unit 11), rồi so số dòng từng bảng.
#   sudo bash deploy/move-to-postgres.sh /var/lib/consolidation/pg     từ PGlite (bản cài cũ trên chính VPS này)
#   sudo bash deploy/move-to-postgres.sh supabase                      từ Supabase (hỏi chuỗi kết nối, không hiện khi dán)
# Needs: install.sh already run (DATABASE_URL_OWNER in the env file, the app started once on the new database so the
# tables exist). The target must hold no orders and no accounts (nothing real is ever overwritten); the PGlite
# folder is copied first and never written. A backup of the new database is taken first. The app is stopped during
# the copy and started again afterwards. DRY_RUN=1 prints the commands.
set -euo pipefail
APP=consolidation
APP_DIR=${APP_DIR:-/opt/$APP}
ENV_FILE=${ENV_FILE:-/etc/$APP.env}
# shellcheck source=deploy/lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

FROM="${1:?Cách dùng: move-to-postgres.sh <thư-mục-PGlite | supabase>}"
[ "${DRY_RUN:-0}" = 1 ] || [ "$(id -u)" -eq 0 ] || { echo "Hãy chạy bằng sudo." >&2; exit 1; }
grep -q '^DATABASE_URL_OWNER=' "$ENV_FILE" 2>/dev/null || [ "${DRY_RUN:-0}" = 1 ] || { echo "Chưa có DATABASE_URL_OWNER trong $ENV_FILE: chạy install.sh trước." >&2; exit 1; }

if [ "$FROM" = supabase ]; then
  # Supabase → Project Settings → Database → Connection string (URI, "Session pooler" or direct, user postgres).
  # Read hidden and handed over in the environment: never on a command line, never printed.
  read -r -s -p "Dán chuỗi kết nối Supabase (postgresql://postgres...): " MOVE_FROM; echo
  case "$MOVE_FROM" in postgres://*|postgresql://*) ;; *) echo "Không phải chuỗi postgresql://" >&2; exit 1 ;; esac
else
  [ -f "$FROM/PG_VERSION" ] || [ "${DRY_RUN:-0}" = 1 ] || { echo "Không thấy dữ liệu PGlite ở $FROM" >&2; exit 1; }
  MOVE_FROM="$FROM"
fi
export MOVE_FROM

cd "$APP_DIR"
echo "Sao lưu cơ sở dữ liệu mới trước khi chép..."
run systemctl start backup.service
run systemctl stop "$APP.service"
trap 'echo "Có lỗi: dữ liệu nguồn không bị đổi. Ứng dụng đang dừng; xem lỗi ở trên rồi chạy lại, hoặc: systemctl start $APP" >&2' ERR
run sudo -u "$APP" -H --preserve-env=MOVE_FROM bash -c 'set -a; . "$0"; set +a; exec npx vitest run --config scripts/move/vitest.move.mts' "$ENV_FILE"
run systemctl start "$APP.service"
echo "Xong. Đăng nhập kiểm tra vài đơn. Dữ liệu PGlite cũ vẫn giữ nguyên ở chỗ cũ (xóa tay sau vài tuần)."
