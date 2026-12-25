#!/usr/bin/env bash
# Owner alerts by Telegram (unit 11). Optional: without TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID nothing is sent.
#   notify.sh send "text"   one message (e.g. a test after setting the bot up)
#   notify.sh disk          message when the data disk is fuller than DISK_ALERT_PCT (default 80), at most once
#                           a day (sla.service runs it every 15 minutes)
set -euo pipefail
# shellcheck source=deploy/lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
DATA_ROOT="${DATA_ROOT:-/var/lib/consolidation}"

case "${1:-}" in
  send)
    notify "${2:?notify.sh send \"nội dung\"}"
    ;;
  disk)
    limit="${DISK_ALERT_PCT:-80}"
    used="$(disk_used_pct "$DATA_ROOT")"
    stamp="$DATA_ROOT/.disk-alert-day"
    today="$(date +%F)"
    if [ "$used" -gt "$limit" ] && [ "$(cat "$stamp" 2>/dev/null || true)" != "$today" ]; then
      notify "Ổ đĩa dữ liệu đã dùng ${used}% (ngưỡng ${limit}%). Xóa bản sao lưu cũ hoặc tăng dung lượng VPS."
      [ "${DRY_RUN:-0}" = 1 ] || echo "$today" > "$stamp"
    fi
    ;;
  *)
    echo "Cách dùng: notify.sh send \"nội dung\" | notify.sh disk" >&2
    exit 2
    ;;
esac
