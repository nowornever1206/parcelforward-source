#!/usr/bin/env bash
# D3 / unit 11: restore a database backup.
#   sudo deploy/restore.sh <pg-….dump[.enc]> [<BACKUP_DIR>/media] [--promote]     VPS Postgres (pg_dump archive)
#   sudo deploy/restore.sh <pg-….tar.gz[.enc]> [<BACKUP_DIR>/media | media-….tar.gz]   old PGlite install
#
# Postgres archive: loads it into a NEW scratch database "<db>_restore_<time>" (the live database is not touched)
# and prints the order count and the custody-move counts of the 10 newest orders: the restore drill. Photos, when
# given, go to a new folder next to MEDIA_DIR. With --promote it then makes the scratch database (and photos) the
# live ones: stops the service, renames the live database to "<db>_before_<time>" (kept), starts the service.
# PGlite archive: as before, loads into a NEW folder, keeps the old one as <DATA_DIR>.before-<time>.
# Nothing is ever deleted. DRY_RUN=1 prints the commands instead.
set -euo pipefail
# shellcheck source=deploy/lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
SERVICE="${SERVICE:-consolidation}"
APP_DIR="${APP_DIR:-/opt/consolidation}"
ENV_FILE="${ENV_FILE:-/etc/consolidation.env}"
DATA_DIR="${DATA_DIR:-/var/lib/consolidation/pg}"
MEDIA_DIR="${MEDIA_DIR:-/var/lib/consolidation/media}"
APP_USER="${APP_USER:-consolidation}"

PROMOTE=0
args=()
for a in "$@"; do if [ "$a" = "--promote" ]; then PROMOTE=1; else args+=("$a"); fi; done
DB_FILE="${args[0]:?Cách dùng: restore.sh <pg-….dump.enc | pg-….tar.gz.enc> [thư-mục-sao-lưu-ảnh] [--promote]}"
MEDIA_FILE="${args[1]:-}"
stamp="$(date -u +%Y%m%d-%H%M%S)"

[ -f "${DB_FILE}" ] || { echo "Không thấy tệp ${DB_FILE}"; exit 1; }
# Full paths before the cd below, so a relative path typed by the user still points at the same file.
DB_FILE="$(realpath "${DB_FILE}")"
if [ -n "${MEDIA_FILE}" ]; then MEDIA_FILE="$(realpath "${MEDIA_FILE}")"; fi
if [ -n "${BACKUP_PRIVATE_KEY_FILE:-}" ]; then BACKUP_PRIVATE_KEY_FILE="$(realpath "${BACKUP_PRIVATE_KEY_FILE}")"; fi
cd "${APP_DIR}"

# Locked backups (.enc): open them first with the owner's private key, into a temporary folder that is
# removed at the end. BACKUP_PRIVATE_KEY_FILE=<backup-private.pem>; the passphrase is asked once per file.
work="$(mktemp -d)"
cleanup() { rm -rf "${work}"; }
trap cleanup EXIT
unlock() {
  local in="$1" out="$2"
  : "${BACKUP_PRIVATE_KEY_FILE:?Bản sao lưu đã mã hóa: đặt BACKUP_PRIVATE_KEY_FILE=<đường dẫn backup-private.pem>}"
  run node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/backup-key.mjs decrypt "${in}" "${out}" "${BACKUP_PRIVATE_KEY_FILE}"
}

# Photos: the mirror folder (since 20/11/2026) or an old archive, into an EMPTY folder.
restore_media() {
  local target="$1"
  run mkdir -p "$(dirname "${target}")"
  if [ -d "${MEDIA_FILE}" ]; then
    run node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/media-backup.mjs restore "${MEDIA_FILE}" "${target}" ${BACKUP_PRIVATE_KEY_FILE:+"${BACKUP_PRIVATE_KEY_FILE}"}
  else
    run mkdir -p "${target}"
    run tar -xzf "${MEDIA_FILE}" -C "${target}" --strip-components=1
  fi
  run chown -R "${APP_USER}:" "${target}"
}

if [[ "${DB_FILE}" == *.dump || "${DB_FILE}" == *.dump.enc ]]; then
  # ---------------------------------------------------------------- VPS Postgres (pg_dump -Fc archive)
  owner_url="$(env_get "${ENV_FILE}" DATABASE_URL_OWNER)"
  DB_NAME="${DB_NAME:-$(printf '%s' "${owner_url}" | sed -n 's|^postgres[a-z]*://[^/]*/\([A-Za-z0-9_]*\).*|\1|p')}"
  DB_OWNER="${DB_OWNER:-$(printf '%s' "${owner_url}" | sed -n 's|^postgres[a-z]*://\([A-Za-z0-9_]*\):.*|\1|p')}"
  DB_NAME="${DB_NAME:-parcelforward}"; DB_OWNER="${DB_OWNER:-pf_owner}"
  scratch="${DB_NAME}_restore_${stamp//-/_}"
  if [[ "${DB_FILE}" == *.enc ]]; then unlock "${DB_FILE}" "${work}/pg.dump"; DB_FILE="${work}/pg.dump"; fi
  pg() { run sudo -u postgres "$@"; }

  trap 'echo "Có lỗi. Cơ sở dữ liệu đang chạy không bị đụng tới. Bản thử (nếu đã tạo): ${scratch}"; cleanup' ERR
  pg createdb -O "${DB_OWNER}" "${scratch}"
  # Read by root and fed on stdin: the postgres user never needs access to the opened file.
  if [ "${DRY_RUN:-0}" = 1 ]; then echo "+ sudo -u postgres pg_restore --no-owner --role=${DB_OWNER} --exit-on-error -d ${scratch} < ${DB_FILE}"; else
    sudo -u postgres pg_restore --no-owner --role="${DB_OWNER}" --exit-on-error -d "${scratch}" < "${DB_FILE}"
  fi
  echo "== Kiểm tra bản khôi phục (${scratch}) =="
  orders="$(sudo -u postgres psql -X -tA -d "${scratch}" -c "select count(*) from c_orders" 2>/dev/null || echo 0)"
  pg psql -X -q -d "${scratch}" -v ON_ERROR_STOP=1 -c "select count(*) as so_don from c_orders" \
    -c "select o.code as don, (select count(*) from c_custody_moves m join c_parcels p on m.subject = 'parcel:' || p.code where p.order_code = o.code) as so_lan_giao_nhan from c_orders o order by o.created_at desc, o.code desc limit 10"
  echo "So hai bảng trên với máy thật (vd trang Đơn hàng, hoặc chạy lệnh này với tên cơ sở dữ liệu ${DB_NAME})."

  if [ "${PROMOTE}" != 1 ]; then
    if [ -n "${MEDIA_FILE}" ]; then restore_media "${MEDIA_DIR}.restore-${stamp}"; echo "Ảnh thử ở ${MEDIA_DIR}.restore-${stamp}"; fi
    echo "Đây là bản THỬ, máy thật không đổi. Xóa khi xong: sudo -u postgres dropdb ${scratch}"
    echo "Muốn dùng bản này làm dữ liệu thật: chạy lại lệnh với --promote."
    exit 0
  fi

  # Checks and slow work first, while the live site still runs: a wrong dump or a failed photo restore stops here.
  if [ "${DRY_RUN:-0}" != 1 ] && [ "${orders:-0}" -eq 0 ] && [ "${ALLOW_EMPTY:-0}" != 1 ]; then
    echo "Bản khôi phục có 0 đơn hàng: không đổi. Nếu đúng là muốn vậy, chạy lại với ALLOW_EMPTY=1." >&2
    exit 1
  fi
  if [ -n "${MEDIA_FILE}" ]; then restore_media "${MEDIA_DIR}.restore-${stamp}"; fi
  DB_APP="$(env_get "${ENV_FILE}" DATABASE_URL | sed -n 's|^postgres[a-z]*://\([A-Za-z0-9_]*\):.*|\1|p')"
  DB_APP="${DB_APP:-pf_app}"

  run systemctl stop "${SERVICE}"
  trap 'echo "Có lỗi khi đổi. Kiểm tra: sudo -u postgres psql -l ; rồi systemctl start ${SERVICE}"; cleanup' ERR
  if ! pg psql -X -q -v ON_ERROR_STOP=1 -d postgres \
    -c "select pg_terminate_backend(pid) from pg_stat_activity where datname = '${DB_NAME}' and pid <> pg_backend_pid()" \
    -c "alter database \"${DB_NAME}\" rename to \"${DB_NAME}_before_${stamp//-/_}\""; then
    run systemctl start "${SERVICE}" # nothing was renamed (e.g. a backup still connected): the old data runs again
    echo "Không đổi tên được cơ sở dữ liệu đang chạy (còn kết nối?). Dữ liệu cũ vẫn giữ, đã chạy lại ${SERVICE}." >&2
    exit 1
  fi
  # Each -c is its own transaction: if the second rename fails, put the live database back and restart.
  if ! pg psql -X -q -v ON_ERROR_STOP=1 -d postgres -c "alter database \"${scratch}\" rename to \"${DB_NAME}\""; then
    pg psql -X -q -v ON_ERROR_STOP=1 -d postgres -c "alter database \"${DB_NAME}_before_${stamp//-/_}\" rename to \"${DB_NAME}\""
    run systemctl start "${SERVICE}"
    echo "Không đổi được sang bản khôi phục; đã trả lại dữ liệu cũ và chạy lại ${SERVICE}." >&2
    exit 1
  fi
  # createdb does not carry install.sh's database grants.
  pg psql -X -q -v ON_ERROR_STOP=1 -d "${DB_NAME}" -c "revoke all on database \"${DB_NAME}\" from public" -c "grant connect on database \"${DB_NAME}\" to ${DB_OWNER}, ${DB_APP}"
  if [ -n "${MEDIA_FILE}" ]; then
    if [ -d "${MEDIA_DIR}" ]; then run mv "${MEDIA_DIR}" "${MEDIA_DIR}.before-${stamp}"; fi
    run mv "${MEDIA_DIR}.restore-${stamp}" "${MEDIA_DIR}"
  fi
  run systemctl start "${SERVICE}"
  echo "Đã khôi phục. Bản cũ giữ ở cơ sở dữ liệu ${DB_NAME}_before_${stamp//-/_} (xóa tay khi đã kiểm tra: sudo -u postgres dropdb ${DB_NAME}_before_${stamp//-/_})."
  exit 0
fi

# ---------------------------------------------------------------- old PGlite install (.tar.gz)
new="${DATA_DIR}.restore-${stamp}"
if [[ "${DB_FILE}" == *.enc ]]; then unlock "${DB_FILE}" "${work}/pg.tar.gz"; DB_FILE="${work}/pg.tar.gz"; fi
if [[ -n "${MEDIA_FILE}" && "${MEDIA_FILE}" == *.enc ]]; then unlock "${MEDIA_FILE}" "${work}/media.tar.gz"; MEDIA_FILE="${work}/media.tar.gz"; fi
# Opened backups stay 0700/0600: only the app user (who loads them below) may read them.
run chown -R "${APP_USER}:" "${work}"

run systemctl stop "${SERVICE}"
trap 'echo "Có lỗi. Dữ liệu cũ vẫn ở nguyên chỗ cũ. Khởi động lại: systemctl start ${SERVICE}"' ERR
run sudo -u "${APP_USER}" node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/restore.mjs "${DB_FILE}" "${new}"
if [ -d "${DATA_DIR}" ]; then run mv "${DATA_DIR}" "${DATA_DIR}.before-${stamp}"; fi
run mv "${new}" "${DATA_DIR}"

if [ -n "${MEDIA_FILE}" ]; then
  if [ -d "${MEDIA_DIR}" ]; then run mv "${MEDIA_DIR}" "${MEDIA_DIR}.before-${stamp}"; fi
  if [ -d "${MEDIA_FILE}" ]; then
    restore_media "${MEDIA_DIR}"
  else
    run mkdir -p "$(dirname "${MEDIA_DIR}")"
    run tar -xzf "${MEDIA_FILE}" -C "$(dirname "${MEDIA_DIR}")"
    run chown -R "${APP_USER}:" "${MEDIA_DIR}"
  fi
fi
run systemctl start "${SERVICE}"
echo "Đã khôi phục. Bản cũ giữ ở ${DATA_DIR}.before-${stamp} (xóa tay khi đã kiểm tra xong)."
