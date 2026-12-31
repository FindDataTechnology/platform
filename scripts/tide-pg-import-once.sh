#!/bin/bash
# 一次性把本地 PG tide 全量快照灌入共享 PG（幂等：先 TRUNCATE 重灌）。
# 由 launchd 拉起，避免会话回收把后台导入打断；凭据只从 ~/.config/fd-shared-pg/roles.env 读，
# 不写进仓库、日志或报告。
set -u
export PATH=/opt/homebrew/opt/postgresql@17/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin
ROOT=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck disable=SC1090
set -a
. "$HOME/.config/fd-shared-pg/roles.env"
set +a
cd "$ROOT"
exec node scripts/tide-pg-to-pg-import.mjs --report /tmp/tide-import-report.json
