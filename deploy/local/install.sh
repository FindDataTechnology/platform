#!/usr/bin/env bash
# 一键安装本地单机抓取 bundle（crawl-capability-portable 1.2）
# 用法：bash deploy/local/install.sh [bundle根目录]（默认脚本所在 deploy/local）
# 只在本机创建运行文件：.env.local 与 sources/；不访问集群、不滚任何生产 tag。
set -euo pipefail

BUNDLE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [ $# -ge 1 ] && [ -n "${1:-}" ]; then
  BUNDLE_DIR="$(cd "$1" && pwd)"
fi

COMPOSE="$BUNDLE_DIR/compose.yaml"
ENV_LOCAL="$BUNDLE_DIR/.env.local"
SOURCES_DIR="$BUNDLE_DIR/sources"

fail() { echo "install: $*" >&2; exit 1; }

[ -f "$COMPOSE" ] || fail "找不到 compose.yaml：$COMPOSE"
command -v docker >/dev/null 2>&1 || fail "本机没有 docker，请先安装 docker"
docker compose version >/dev/null 2>&1 || fail "docker compose 不可用，请装 compose v2"

# 1) 生成本地 env（已存在则不覆盖，避免抹掉用户填的口令）。
#    模板内联在脚本里——不依赖被 .gitignore 排除的 .env.local.example 是否随 bundle 交付。
if [ -f "$ENV_LOCAL" ]; then
  echo "install: $ENV_LOCAL 已存在，跳过（未覆盖你的配置）"
else
  cat > "$ENV_LOCAL" <<'TPL'
# 本地 bundle 配置——所有口令留空，在 .env.local 里填你自己的值，不要提交本文件。
LOCAL_DB_NAME=crawl
LOCAL_DB_USER=crawl
LOCAL_DB_PASSWORD=
FD_CRAWL_DB_URL=
SOURCES_DIR=./sources
RUNNER_IMAGE=fd-industry-crawl-runner:local
# 快照类源（manifest.limit >= 1000）需要把落库上限抬到同一值：
# FD_WRITER_MAX_ITEMS=20000
TPL
  echo "install: 已生成 $ENV_LOCAL —— 请先填 LOCAL_DB_PASSWORD / FD_CRAWL_DB_URL / RUNNER_IMAGE"
fi

# 2) 建源目录骨架（加源只往这里写 manifest + 适配器，runner 本体不动）
mkdir -p "$SOURCES_DIR/spiders" "$SOURCES_DIR/fd_industry_data" "$SOURCES_DIR/universes"
echo "install: 源目录就绪 $SOURCES_DIR （spiders/ fd_industry_data/ universes/）"

echo "install: 下一步见 docs/runbooks/crawl-local-runbook.md —— 填 .env.local、放源、起量、验收 rows>0"
