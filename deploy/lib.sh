#!/usr/bin/env bash
# Shared helpers for the deploy scripts (sourced, not run). Unit 11.
#   DRY_RUN=1  print every command that would change the server instead of running it.

# run CMD ARGS...: runs it, or prints it under DRY_RUN=1. Never pass a secret as an argument (it would be
# printed here and visible in `ps`): secrets go through env files, stdin or environment variables.
run() {
  if [ "${DRY_RUN:-0}" = 1 ]; then
    printf '+ %s\n' "$*"
  else
    "$@"
  fi
}

# notify "text": one message to the owner's Telegram (TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID from the env file).
# Optional and best-effort: no token = nothing sent; a failure never stops the caller. The token goes to curl on
# stdin (a config line), never on the command line.
notify() {
  local text="[ParcelForward · $(hostname -s 2>/dev/null || echo server)] $1"
  if [ -z "${TELEGRAM_BOT_TOKEN:-}" ] || [ -z "${TELEGRAM_CHAT_ID:-}" ]; then return 0; fi
  if [ "${DRY_RUN:-0}" = 1 ]; then printf '+ notify: %s\n' "$text"; return 0; fi
  printf 'url = "https://api.telegram.org/bot%s/sendMessage"\n' "$TELEGRAM_BOT_TOKEN" |
    curl -fsS -m 10 -K - --data-urlencode "chat_id=${TELEGRAM_CHAT_ID}" --data-urlencode "text=${text}" >/dev/null 2>&1 || true
}

# Percentage of the disk holding $1 that is used (integer).
disk_used_pct() {
  df -P "$1" | awk 'NR==2 { gsub("%", "", $5); print $5 }'
}

# Dies when a data path (env file, media, backups, database folder) lies inside the code folder: a deploy
# (rsync --delete, git reset) must never be able to remove it.
assert_outside() {
  local code_dir="$1"; shift
  local p
  for p in "$@"; do
    [ -n "$p" ] || continue
    case "${p%/}/" in
      "${code_dir%/}/"*) printf 'LỖI: %s nằm trong %s: một lần cập nhật có thể xóa nó. Chuyển ra ngoài (vd /var/lib/consolidation).\n' "$p" "$code_dir" >&2; exit 1 ;;
    esac
  done
}

# Value of KEY in an env file (first match), without sourcing the whole file.
env_get() {
  { grep -E "^$2=" "$1" 2>/dev/null || true; } | head -n 1 | cut -d= -f2-
}
