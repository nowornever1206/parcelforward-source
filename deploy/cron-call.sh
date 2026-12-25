#!/usr/bin/env bash
# Calls an internal cron route of the app on 127.0.0.1 with its Bearer secret.
# Usage: cron-call.sh <path> <SECRET_VAR_NAME> <timeout_seconds>
# The secret goes to curl on stdin (printf is a shell builtin), never on a command line other users can read in `ps`.
set -euo pipefail
path="$1"; var="$2"; timeout="${3:-120}"
secret="${!var:-}"
if [ -z "${secret}" ]; then echo "${var} chưa đặt trong /etc/consolidation.env" >&2; exit 1; fi
printf 'header = "Authorization: Bearer %s"\n' "${secret}" | curl -fsS -m "${timeout}" -K - -X POST "http://127.0.0.1:3000${path}"
