#!/usr/bin/env bash
# 一键安装本地单机抓取交付包（crawl-capability-portable 1.2）
# 用法：bash deploy/local/install.sh [交付包所在目录]（默认脚本所在 deploy/local）
# 只在本机创建运行文件：.env.local 与 sources/；不访问集群、不滚任何生产 tag。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
LOCAL_DIR="$SCRIPT_DIR"
if [ $# -ge 1 ] && [ -n "${1:-}" ]; then
  LOCAL_DIR="$(cd "$1" && pwd)"
fi

COMPOSE="$LOCAL_DIR/compose.yaml"
ENV_LOCAL="$LOCAL_DIR/.env.local"
SOURCES_DIR="$LOCAL_DIR/sources"

fail() { echo "install: $*" >&2; exit 1; }

[ -f "$COMPOSE" ] || fail "找不到 compose.yaml：$COMPOSE"
[ -f "$LOCAL_DIR/scheduler.py" ] || fail "找不到 scheduler.py：$LOCAL_DIR/scheduler.py"
command -v docker >/dev/null 2>&1 || fail "本机没有 docker，请先安装 docker"
docker compose version >/dev/null 2>&1 || fail "docker compose 不可用，请装 compose v2"

# 1) 生成本地 env（已存在则不覆盖，避免抹掉用户填的口令）。
#    口令自动生成并与 FD_CRAWL_DB_URL 保持一致，用户无需手工对齐两处。
if [ -f "$ENV_LOCAL" ]; then
  echo "install: $ENV_LOCAL 已存在，跳过（未覆盖你的配置）"
else
  TEMPLATE="$REPO_ROOT/.env.local.example"
  PASSWORD="$(od -An -N16 -tx1 /dev/urandom 2>/dev/null | tr -d ' \n' || true)"
  [ -n "$PASSWORD" ] || PASSWORD="$(date +%s)"
  if [ -f "$TEMPLATE" ]; then
    cp "$TEMPLATE" "$ENV_LOCAL"
    sed -i.bak "s/change-me/$PASSWORD/g" "$ENV_LOCAL"
    rm -f "$ENV_LOCAL.bak"
  else
    cat > "$ENV_LOCAL" <<TPL
# 本地交付包配置——口令自动生成，不要提交本文件。
LOCAL_DB_NAME=crawl
LOCAL_DB_USER=crawl
LOCAL_DB_PASSWORD=$PASSWORD
FD_CRAWL_DB_URL=postgres://crawl:$PASSWORD@db:5432/crawl
SOURCES_DIR=./sources
RUNNER_IMAGE=ccr.ccs.tencentyun.com/finddata/fd-industry-runner:sha-d99474d
LOCAL_SCHEDULER_TICK_SECONDS=30
TPL
  fi
  chmod 600 "$ENV_LOCAL"
  echo "install: 已生成 $ENV_LOCAL（数据库口令自动生成，无需手填）"
fi

# 2) 建源目录骨架（加源只往这里写 manifest + 适配器，runner 本体不动）
mkdir -p "$SOURCES_DIR/spiders" "$SOURCES_DIR/universes"
echo "install: 源目录就绪 $SOURCES_DIR （spiders/ universes/）"

echo "install: 下一步见 docs/runbooks/crawl-local-runbook.md —— 三步起量并验收 rows>0"