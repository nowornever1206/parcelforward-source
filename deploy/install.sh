#!/usr/bin/env bash
# Cài ứng dụng lên Ubuntu 24.04 trống. Chạy lại nhiều lần vẫn an toàn (không mất dữ liệu, không đổi khóa/mật khẩu).
# Cách dùng (quyền root):  sudo bash deploy/install.sh
# Biến tuỳ chọn: DOMAIN, BACKUP_PUBLIC_KEY, REPO_URL (nếu không có, chép mã từ thư mục chứa script), BRANCH, NODE_MAJOR.
# DRY_RUN=1: chỉ in các lệnh sẽ chạy, không đổi gì (chạy được cả trên máy không phải Ubuntu).
set -euo pipefail

APP=consolidation
APP_DIR=${APP_DIR:-/opt/$APP}
DATA_ROOT=${DATA_ROOT:-/var/lib/$APP}
ENV_FILE=${ENV_FILE:-/etc/$APP.env}
NODE_MAJOR=${NODE_MAJOR:-22}
PG_MAJOR=16
DB_NAME=parcelforward
DB_OWNER=pf_owner # owns the tables: migrations, backups (DATABASE_URL_OWNER)
DB_APP=pf_app     # what the app logs in as: no DDL, row-level security applies (unit 10b, DATABASE_URL)
BRANCH=${BRANCH:-main}
SRC_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
# shellcheck source=deploy/lib.sh
. "$SRC_DIR/deploy/lib.sh"

log() { printf '\n==> %s\n' "$*"; }
die() { printf 'LỖI: %s\n' "$*" >&2; exit 1; }
DRY=${DRY_RUN:-0}

if [ "$DRY" != 1 ]; then
  [ "$(id -u)" -eq 0 ] || die "Hãy chạy bằng sudo: sudo bash deploy/install.sh"
  # shellcheck source=/dev/null
  . /etc/os-release
  [ "${ID:-}" = "ubuntu" ] && [ "${VERSION_ID:-}" = "24.04" ] || die "Chỉ hỗ trợ Ubuntu 24.04 (có sẵn PostgreSQL $PG_MAJOR)."
fi
assert_outside "$APP_DIR" "$ENV_FILE" "$DATA_ROOT"

export DEBIAN_FRONTEND=noninteractive

log "Cài gói cơ bản"
run apt-get update -y
run apt-get install -y ca-certificates curl gnupg git openssl ufw rsync debian-keyring debian-archive-keyring apt-transport-https

log "Cài Node.js $NODE_MAJOR"
if [ "$DRY" = 1 ] || ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt "$NODE_MAJOR" ]; then
  run install -d -m 0755 /etc/apt/keyrings
  run sh -c "curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg"
  run sh -c "echo 'deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_$NODE_MAJOR.x nodistro main' > /etc/apt/sources.list.d/nodesource.list"
  run apt-get update -y
  run apt-get install -y nodejs
fi

log "Cài Caddy"
if [ "$DRY" = 1 ] || ! command -v caddy >/dev/null; then
  run sh -c "curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg"
  run sh -c "curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt > /etc/apt/sources.list.d/caddy-stable.list"
  run apt-get update -y
  run apt-get install -y caddy
fi

log "Cài PostgreSQL $PG_MAJOR (chỉ nghe trên máy này) và rclone"
run apt-get install -y "postgresql-$PG_MAJOR" "postgresql-client-$PG_MAJOR" rclone
# Ubuntu's default is already localhost; written down so a later edit of postgresql.conf cannot open it.
run sh -c "printf '%s\n' \"listen_addresses = 'localhost'\" > /etc/postgresql/$PG_MAJOR/main/conf.d/10-$APP.conf"
run systemctl enable postgresql
run systemctl restart postgresql

log "Tạo người dùng hệ thống $APP"
id -u "$APP" >/dev/null 2>&1 || run useradd --system --home-dir "$DATA_ROOT" --shell /usr/sbin/nologin "$APP"
run install -d -o "$APP" -g "$APP" -m 0750 "$DATA_ROOT" "$DATA_ROOT/media" "$DATA_ROOT/backups"

log "Lấy mã nguồn vào $APP_DIR"
if [ -n "${REPO_URL:-}" ]; then
  if [ -d "$APP_DIR/.git" ]; then
    # as the owner (a re-run): root gets "dubious ownership" in a folder chowned to $APP below
    run sudo -u "$APP" -H git -C "$APP_DIR" fetch --depth 1 origin "$BRANCH"
    run sudo -u "$APP" -H git -C "$APP_DIR" reset --hard FETCH_HEAD
  else
    run git clone --depth 1 --branch "$BRANCH" "$REPO_URL" "$APP_DIR"
  fi
elif [ "$SRC_DIR" != "$APP_DIR" ]; then
  run install -d "$APP_DIR"
  # --delete only touches the code folder; data lives in $DATA_ROOT and /etc (checked above), and excluded
  # paths (.env*, .data, node_modules, .next) are never deleted on the server.
  run rsync -a --delete --exclude node_modules --exclude .next --exclude .data --exclude '.env*' "$SRC_DIR"/ "$APP_DIR"/
fi
run chown -R "$APP:$APP" "$APP_DIR"
run chmod 0755 "$APP_DIR"/deploy/*.sh

log "Tệp cấu hình $ENV_FILE"
if [ "$DRY" = 1 ]; then
  echo "+ (tạo/bổ sung $ENV_FILE: khóa ngẫu nhiên, DATABASE_URL, DATABASE_URL_OWNER, TOTP_ENC_KEY, BACKUP_PUBLIC_KEY; 0640 root:$APP; không in giá trị)"
  DOMAIN=${DOMAIN:-app.example.vn}
else
  umask 077
  if [ ! -f "$ENV_FILE" ]; then
    DOMAIN=${DOMAIN:-}
    while [ -z "$DOMAIN" ]; do read -r -p "Tên miền (vd: app.congty.vn): " DOMAIN; done
    cat > "$ENV_FILE" <<ENV
# Tạo bởi install.sh. Giữ bí mật; không gửi tệp này cho ai.
NODE_ENV=production
DOMAIN=$DOMAIN
DATA_DIR=$DATA_ROOT/pg
MEDIA_DIR=$DATA_ROOT/media
BACKUP_DIR=$DATA_ROOT/backups
# Chỉ đặt khi tên miền đi qua proxy của Cloudflare (đám mây cam): CLIENT_IP_HEADER=cf-connecting-ip
# Cảnh báo qua Telegram (tuỳ chọn, xem deploy/README.md): TELEGRAM_BOT_TOKEN=  TELEGRAM_CHAT_ID=
ENV
  else
    echo "Đã có, giữ nguyên các khóa cũ; chỉ thêm khóa còn thiếu."
  fi
  # Every key is added only when missing: a re-run never changes a secret or a database password.
  add() { grep -q "^$1=" "$ENV_FILE" || printf '%s=%s\n' "$1" "$2" >> "$ENV_FILE"; }
  add SESSION_SECRET "$(openssl rand -hex 32)"
  add MEDIA_PURGE_SECRET "$(openssl rand -hex 32)"
  add SLA_CRON_SECRET "$(openssl rand -hex 24)"
  add BACKUP_SECRET "$(openssl rand -hex 24)"
  add BACKUP_DIR "$DATA_ROOT/backups"
  add MEDIA_DIR "$DATA_ROOT/media"
  # Keep a copy with the backup keys: a lost key means every account sets two-step sign-in up again.
  add TOTP_ENC_KEY "$(openssl rand -base64 32)"
  add DATABASE_URL_OWNER "postgres://$DB_OWNER:$(openssl rand -hex 24)@127.0.0.1:5432/$DB_NAME"
  add DATABASE_URL "postgres://$DB_APP:$(openssl rand -hex 24)@127.0.0.1:5432/$DB_NAME"
  if ! grep -q '^BACKUP_PUBLIC_KEY=.' "$ENV_FILE"; then
    KEY=${BACKUP_PUBLIC_KEY:-}
    while [ -z "$KEY" ]; do read -r -p "Dán BACKUP_PUBLIC_KEY (một dòng trong backup-public.txt, xem deploy/SAO-LUU.md): " KEY; done
    sed -i '/^BACKUP_PUBLIC_KEY=/d' "$ENV_FILE"
    printf 'BACKUP_PUBLIC_KEY=%s\n' "$KEY" >> "$ENV_FILE"
  fi
  umask 022
  chown root:"$APP" "$ENV_FILE"
  chmod 0640 "$ENV_FILE"
  DOMAIN=$(env_get "$ENV_FILE" DOMAIN)
fi
[ -n "$DOMAIN" ] || die "Thiếu DOMAIN trong $ENV_FILE"
assert_outside "$APP_DIR" "$(env_get "$ENV_FILE" MEDIA_DIR)" "$(env_get "$ENV_FILE" BACKUP_DIR)" "$(env_get "$ENV_FILE" DATA_DIR)"

log "Cơ sở dữ liệu $DB_NAME, vai trò $DB_OWNER và $DB_APP"
if [ "$DRY" = 1 ]; then
  echo "+ sudo -u postgres psql  (tạo/cập nhật $DB_OWNER, $DB_APP LOGIN với mật khẩu trong $ENV_FILE; không in mật khẩu)"
  echo "+ sudo -u postgres createdb -O $DB_OWNER $DB_NAME   (nếu chưa có)"
else
  pw_of() { env_get "$ENV_FILE" "$1" | sed -n 's|^postgres://[^:]*:\([^@]*\)@.*|\1|p'; }
  OWNER_PW=$(pw_of DATABASE_URL_OWNER)
  APP_PW=$(pw_of DATABASE_URL)
  [ -n "$OWNER_PW" ] && [ -n "$APP_PW" ] || die "Không đọc được mật khẩu cơ sở dữ liệu trong $ENV_FILE."
  # Passwords go to psql on stdin (never on a command line, never printed). Same password on every re-run.
  sudo -u postgres psql -X -q -v ON_ERROR_STOP=1 -d postgres >/dev/null <<SQL
do \$\$ begin
  if not exists (select from pg_roles where rolname = '$DB_OWNER') then create role $DB_OWNER login; end if;
  if not exists (select from pg_roles where rolname = '$DB_APP') then create role $DB_APP login; end if;
end \$\$;
alter role $DB_OWNER with login nosuperuser nocreaterole nocreatedb password '$OWNER_PW';
alter role $DB_APP with login nosuperuser nocreaterole nocreatedb noinherit password '$APP_PW';
SQL
  if ! sudo -u postgres psql -X -tAc "select 1 from pg_database where datname = '$DB_NAME'" | grep -q 1; then
    sudo -u postgres createdb -O "$DB_OWNER" "$DB_NAME"
  fi
  # The app (pf_app) only reads and writes rows; tables, policies and grants come from the app's migrations
  # (run at start-up as $DB_OWNER, migration 026).
  sudo -u postgres psql -X -q -v ON_ERROR_STOP=1 -d "$DB_NAME" -c "revoke all on database $DB_NAME from public" -c "grant connect on database $DB_NAME to $DB_OWNER, $DB_APP"
fi

log "Cài thư viện và build (có thể mất vài phút)"
cd "$APP_DIR" 2>/dev/null || [ "$DRY" = 1 ]
run sudo -u "$APP" -H npm ci --no-audit --no-fund
run sudo -u "$APP" -H env NODE_ENV=production DATA_DIR="$DATA_ROOT/pg" MEDIA_DIR="$DATA_ROOT/media" npm run build

log "Cài dịch vụ systemd"
for u in "$APP.service" purge-media.service purge-media.timer backup.service backup.timer sla.service sla.timer; do
  run install -m 0644 "$APP_DIR/deploy/$u" "/etc/systemd/system/$u"
done
run systemctl daemon-reload
run systemctl enable "$APP.service" purge-media.timer backup.timer sla.timer
run systemctl restart "$APP.service"
run systemctl start purge-media.timer backup.timer sla.timer

log "Cấu hình Caddy cho $DOMAIN"
run sh -c "sed 's/__DOMAIN__/$DOMAIN/g' '$APP_DIR/deploy/Caddyfile.template' > /etc/caddy/Caddyfile"
run caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
run systemctl enable caddy
run systemctl reload caddy || run systemctl restart caddy

log "Tường lửa: chỉ mở 22, 80, 443 (PostgreSQL không mở ra ngoài)"
run ufw allow 22/tcp
run ufw allow 80/tcp
run ufw allow 443/tcp
run ufw --force enable

log "Kiểm tra"
if [ "$DRY" != 1 ]; then
  ok=0
  for _ in $(seq 1 30); do
    if curl -fsS http://127.0.0.1:3000/api/health >/dev/null; then echo "Ứng dụng đang chạy."; ok=1; break; fi
    sleep 2
  done
  [ "$ok" = 1 ] || die "Ứng dụng chưa lên. Xem: journalctl -u $APP -n 50 (nếu thiếu biến môi trường, dòng đầu ghi tên biến), sửa $ENV_FILE rồi chạy lại install.sh."
  # One real backup now: a mistyped BACKUP_PUBLIC_KEY would otherwise fail every night without anyone seeing it.
  if [ "$ok" = 1 ]; then
    systemctl start backup.service || die "Sao lưu thử bị lỗi (thường do BACKUP_PUBLIC_KEY dán sai). Xem: journalctl -u backup.service -n 50, sửa $ENV_FILE rồi chạy lại install.sh."
    echo "Sao lưu thử: xong."
  fi
  if [ -f "$DATA_ROOT/pg/PG_VERSION" ]; then
    echo
    echo "CHÚ Ý: còn dữ liệu cũ (PGlite) ở $DATA_ROOT/pg. Chuyển sang PostgreSQL: sudo bash $APP_DIR/deploy/move-to-postgres.sh $DATA_ROOT/pg"
  fi
fi
echo
echo "Xong. Mở https://$DOMAIN (cần trỏ tên miền về IP máy chủ trước)."
echo "Tạo tài khoản chủ (lần đầu): sudo bash $APP_DIR/deploy/create-owner.sh"
echo "Xem nhật ký: journalctl -u $APP -f"
