#!/usr/bin/env bash
# Cập nhật bản mới: sao lưu trước, lấy mã, build, khởi động lại; bản mới không lên thì tự quay về bản cũ.
# Cách dùng: sudo bash /opt/consolidation/deploy/update.sh      (DRY_RUN=1: chỉ in các lệnh, không làm gì)
# Never deletes data: the env file (/etc), MEDIA_DIR, the backups and the database live outside the code folder
# (checked below), and `git reset --hard` leaves untracked files alone (no `git clean` here, ever).
set -euo pipefail
APP=consolidation
APP_DIR=${APP_DIR:-/opt/$APP}
ENV_FILE=${ENV_FILE:-/etc/$APP.env}
BRANCH=${BRANCH:-main}
# shellcheck source=deploy/lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

[ "${DRY_RUN:-0}" = 1 ] || [ "$(id -u)" -eq 0 ] || { echo "Hãy chạy bằng sudo." >&2; exit 1; }
cd "$APP_DIR"
assert_outside "$APP_DIR" "$ENV_FILE" "$(env_get "$ENV_FILE" MEDIA_DIR)" "$(env_get "$ENV_FILE" BACKUP_DIR)" "$(env_get "$ENV_FILE" DATA_DIR)"
healthy() {
  [ "${DRY_RUN:-0}" = 1 ] && return 0
  for _ in $(seq 1 30); do
    curl -fsS http://127.0.0.1:3000/api/health >/dev/null && return 0
    sleep 2
  done
  return 1
}
# Steps joined with && on purpose: inside `if` (below) bash ignores `set -e`, so each failure must return.
# Unit 17: the packing helper (Rust). The app works without it (the screen says it cannot suggest), so a VPS
# without Rust still deploys; with Rust, a helper that does not build stops the deploy like any build error.
build_packer() {
  [ -f packer/Cargo.toml ] || return 0
  if ! sudo -u "$APP" -H bash -lc 'command -v cargo' >/dev/null 2>&1; then
    echo "Chưa cài Rust cho tài khoản $APP: bỏ qua gợi ý xếp thùng (deploy/README.md mục 9)." >&2
    return 0
  fi
  run sudo -u "$APP" -H bash -lc 'cd packer && cargo build --release --locked'
}
build() {
  run sudo -u "$APP" -H npm ci --no-audit --no-fund && build_packer &&
    run sudo -u "$APP" -H env NODE_ENV=production DATA_DIR="/var/lib/$APP/pg" MEDIA_DIR="/var/lib/$APP/media" npm run build
}
# Audit 21/11/2026 / unit 11: a backup is taken before anything changes, and the deploy stops if it fails
# (a migration is never undone by hand: the way back is this backup, deploy/restore.sh).
if [ "${DRY_RUN:-0}" != 1 ] && ! systemctl cat backup.service >/dev/null 2>&1; then
  echo "Chưa cài dịch vụ sao lưu (backup.service): chạy lại install.sh trước khi cập nhật." >&2
  exit 1
fi
echo "Sao lưu trước khi cập nhật..."
run systemctl start backup.service || { echo "Sao lưu lỗi: dừng cập nhật. Xem: journalctl -u backup.service -n 50" >&2; exit 1; }
if [ -d .git ]; then
  PREV=$(sudo -u "$APP" -H git rev-parse HEAD) # as the owner: root gets "dubious ownership" in this folder
  run sudo -u "$APP" -H git fetch --depth 1 origin "$BRANCH"
  run sudo -u "$APP" -H git reset --hard FETCH_HEAD
else
  echo "Không có git trong $APP_DIR: chép mã mới vào rồi chạy lại install.sh." >&2
  exit 1
fi
# One step, so a failed build (type error, out of memory, npm down) also falls into the rollback below
# instead of stopping `set -e` with the new code half-built and no alert.
deploy_new() {
  run chmod 0755 deploy/*.sh && build || return 1 # git checks scripts out as 0644
  for u in "$APP.service" purge-media.service purge-media.timer backup.service backup.timer sla.service sla.timer; do
    if [ -f "deploy/$u" ]; then run install -m 0644 "deploy/$u" "/etc/systemd/system/$u" || return 1; fi
  done
  run systemctl daemon-reload || return 1
  run systemctl enable backup.timer sla.timer >/dev/null 2>&1 || true
  run systemctl restart "$APP.service"
}
if deploy_new && healthy; then echo "Cập nhật xong, ứng dụng đang chạy."; exit 0; fi

echo "Bản mới không lên (xem: journalctl -u $APP -n 100). Quay về bản cũ $PREV..." >&2
if run sudo -u "$APP" -H git reset --hard "$PREV" && run chmod 0755 deploy/*.sh && build && run systemctl restart "$APP.service" && healthy; then
  echo "Đã quay về bản cũ, ứng dụng đang chạy. Bản mới cần sửa trước khi cập nhật lại." >&2
else
  echo "Bản cũ cũng không lên: có thể cơ sở dữ liệu hỏng, hoặc thiếu biến môi trường (journalctl -u $APP -n 50 ghi tên biến). Khôi phục từ bản sao lưu vừa tạo (deploy/SAO-LUU.md)." >&2
fi
TELEGRAM_BOT_TOKEN=$(env_get "$ENV_FILE" TELEGRAM_BOT_TOKEN) TELEGRAM_CHAT_ID=$(env_get "$ENV_FILE" TELEGRAM_CHAT_ID) \
  notify "Cập nhật lỗi, đã thử quay về bản $PREV. Xem: journalctl -u $APP -n 100"
exit 1
