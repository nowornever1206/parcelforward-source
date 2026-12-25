#!/usr/bin/env bash
# D3 / unit 11: nightly backup. Called by backup.service (timer backup.timer) and by update.sh before each deploy.
# Database:
#  - VPS Postgres (DATABASE_URL set): pg_dump -Fc as the table owner (DATABASE_URL_OWNER), locked with
#    BACKUP_PUBLIC_KEY while it streams (scripts/pg-backup.mjs): pg-YYYYMMDD-HHMMSS.dump.enc, 0600.
#  - PGlite (no DATABASE_URL, dev / old installs): dumped INSIDE the running app (POST /api/c-backup, Bearer
#    BACKUP_SECRET) because PGlite allows only one process on the data folder.
# Any failure ends the run with an error and a Telegram message to the owner (when TELEGRAM_* are set).
# DRY_RUN=1 prints the commands instead.
set -euo pipefail
# shellcheck source=deploy/lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
APP_DIR="${APP_DIR:-/opt/consolidation}"
APP_URL="${APP_URL:-http://127.0.0.1:3000}"
BACKUP_DIR="${BACKUP_DIR:-/var/lib/consolidation/backups}"
KEEP="${BACKUP_KEEP:-14}"
umask 077
trap 'code=$?; if [ "$code" != 0 ]; then notify "Sao lưu LỖI (mã $code). Xem: journalctl -u backup.service -n 50"; fi' EXIT

# 1) Database (keeps the newest $KEEP).
if [ -n "${DATABASE_URL:-}" ]; then
  (cd "${APP_DIR}" && BACKUP_DIR="${BACKUP_DIR}" BACKUP_KEEP="${KEEP}" run node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/pg-backup.mjs)
else
  : "${BACKUP_SECRET:?BACKUP_SECRET chưa đặt}"
  # The secret goes to curl on stdin (a config line), not on the command line.
  if [ "${DRY_RUN:-0}" = 1 ]; then echo "+ curl -X POST ${APP_URL}/api/c-backup"; else
    printf 'header = "Authorization: Bearer %s"\n' "${BACKUP_SECRET}" | curl -fsS --max-time 600 -K - -X POST "${APP_URL}/api/c-backup"
    echo
  fi
fi

# 2) Photos / videos: a MIRROR at BACKUP_DIR/media, not a nightly archive. Each photo is copied (locked with
#    the owner's key when BACKUP_PUBLIC_KEY is set) once, the first night after it is taken; photos that left
#    the live folder (retention, privacy erase) stay BACKUP_KEEP more days, then go. The mirror is about the
#    size of the photo folder itself. (Before 20/11/2026 this tarred every photo every night and kept 14
#    archives: ~250 GB at 100 orders/day. Old media-*.tar.gz* archives can be deleted by hand.)
#    It refuses to run (mirror untouched) when MEDIA_DIR is empty or half the photos vanished at once: then the
#    database copy below still goes off-site, the photo copy off-site is NOT synced, and the run ends failed.
MEDIA_OK=1
if [ -n "${MEDIA_DIR:-}" ] && [ -d "${MEDIA_DIR}" ]; then
  if ! (cd "${APP_DIR}" && BACKUP_KEEP="${KEEP}" run node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/media-backup.mjs backup "${MEDIA_DIR}" "${BACKUP_DIR}/media"); then
    MEDIA_OK=0
  fi
fi

# 3) Optional copy off the server (e.g. the owner's Google Drive through rclone, set up once by the owner:
#    see SAO-LUU.md). Only LOCKED files ever leave the server. Nothing piles up there either: database
#    backups older than BACKUP_KEEP days are deleted from the remote, and the photo mirror is synced (photos
#    that left the mirror are deleted from the remote too, and not kept in Drive's trash).
if [ -n "${BACKUP_RCLONE_REMOTE:-}" ]; then
  if [ -z "${BACKUP_PUBLIC_KEY:-}" ]; then
    echo "Bỏ qua chép ra ngoài: chưa đặt BACKUP_PUBLIC_KEY (không gửi bản chưa mã hóa ra khỏi máy chủ)." >&2
  else
    run rclone copy "${BACKUP_DIR}" "${BACKUP_RCLONE_REMOTE}" --include "/pg-*.enc" --max-age 2d
    run rclone delete "${BACKUP_RCLONE_REMOTE}" --include "/pg-*.enc" --min-age "${KEEP}d"
    if [ -d "${BACKUP_DIR}/media" ] && [ "${MEDIA_OK}" = 1 ]; then
      run rclone sync "${BACKUP_DIR}/media" "${BACKUP_RCLONE_REMOTE}/media" --include "*.enc" --drive-use-trash=false
    fi
  fi
fi
echo "Sao lưu xong: $(ls -1t "${BACKUP_DIR}" 2>/dev/null | head -n 2 | tr '\n' ' ')"
# Disk check rides along (also every 15 minutes from sla.service).
DATA_ROOT="$(dirname "${BACKUP_DIR}")" "$(dirname "${BASH_SOURCE[0]}")/notify.sh" disk || true
if [ "${MEDIA_OK}" != 1 ]; then
  echo "LỖI: sao lưu ảnh bị dừng (xem dòng 'Dừng sao lưu ảnh' ở trên). Bản sao lưu ảnh cũ vẫn giữ nguyên." >&2
  exit 1
fi
