#!/usr/bin/env bash
# 配置数据对账：系统配置 / 租户配置 / fleet 配置。
set -uo pipefail
DATABASE_URL="${FD_OPEN_DATA_MCP_DATABASE_URL:-}"
if [[ -z "${DATABASE_URL}" ]]; then echo "[audit-config][BLOCKED_ENV] FD_OPEN_DATA_MCP_DATABASE_URL 未设置" >&2; exit 2; fi
if ! command -v psql >/dev/null 2>&1; then echo "[audit-config][BLOCKED_ENV] 本机无 psql" >&2; exit 2; fi

psql "${DATABASE_URL}" -t -A -F',' -c "
WITH stats AS (
  SELECT 'system_config' AS table_name, COUNT(*) AS row_count,
         MD5(STRING_AGG(MD5(key || '=' || value), '' ORDER BY key)) AS config_hash FROM system_config
  UNION ALL SELECT 'tenant_config', COUNT(*),
         MD5(STRING_AGG(MD5(tenant_id || '=' || key || '=' || value), '' ORDER BY tenant_id, key)) FROM tenant_config
  UNION ALL SELECT 'fleet_config', COUNT(*),
         MD5(STRING_AGG(MD5(fleet_id || '=' || key || '=' || value), '' ORDER BY fleet_id, key)) FROM fleet_config
)
SELECT json_agg(to_jsonb(stats)) FROM stats;" | jq .
