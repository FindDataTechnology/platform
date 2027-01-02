#!/bin/sh
# 万星词元只读 MCP 桥接 · 本地网关 shim
#
# 供 fd-mcp-gateway 的 stdio server 入口调用：网关进程环境通常没有
# SUB2API_ADMIN_KEY，也不应把明文 key 写进网关数据库的 server.env。
# 这里在子进程启动时从本地 recipe 的 600 权限 .env 读取所需键，再 exec
# server/ciyuan-mcp.js；凭据仍然由 fd-payments 的 credential boundary 解析，
# 不进命令行、不进网关目录、不打印。
#
# 环境变量：
#   CIYUAN_LOCAL_STATE_DIR  本地 recipe 状态目录（默认 ~/.facet/ciyuan-local）
#   CIYUAN_LOCAL_PORT       未在 .env 给出 SUB2API_BASE_URL 时的端口（默认 32080）
#   CIYUAN_MCP_NODE         覆盖 node 可执行文件（默认 node；测试用）

set -eu

ENV_FILE="${CIYUAN_LOCAL_STATE_DIR:-$HOME/.facet/ciyuan-local}/.env"
if [ -r "$ENV_FILE" ]; then
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in
      SUB2API_ADMIN_KEY=*|SUB2API_BASE_URL=*|FACET_CIYUAN_URL=*)
        export "$line"
        ;;
    esac
  done <"$ENV_FILE"
fi

: "${SUB2API_BASE_URL:=http://127.0.0.1:${CIYUAN_LOCAL_PORT:-32080}}"
export SUB2API_BASE_URL

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
exec "${CIYUAN_MCP_NODE:-node}" "$SCRIPT_DIR/ciyuan-mcp.js"