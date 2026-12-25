#!/usr/bin/env bash
# Tạo tài khoản chủ hệ thống lần đầu, hoặc đặt lại mật khẩu chủ:  sudo bash deploy/create-owner.sh [--reset | --force-additional]
# Unit 11: reads DATABASE_URL_OWNER from the env file itself (the password never appears on a command line).
# Asks email, name and the password twice (hidden). The app may keep running (PostgreSQL).
set -euo pipefail
APP=consolidation
APP_DIR=${APP_DIR:-/opt/$APP}
ENV_FILE=${ENV_FILE:-/etc/$APP.env}
[ "$(id -u)" -eq 0 ] || { echo "Hãy chạy bằng sudo." >&2; exit 1; }
cd "$APP_DIR"
exec sudo -u "$APP" -H bash -c 'set -a; . "$0"; set +a; exec npm run --silent create-owner -- "$@"' "$ENV_FILE" "$@"
