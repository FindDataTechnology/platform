#!/usr/bin/env bash
# 生成物数据对账：合同 / 评审报告 / 案例分析。
set -uo pipefail
DATABASE_URL="${FD_OPEN_DATA_MCP_DATABASE_URL:-}"
if [[ -z "${DATABASE_URL}" ]]; then echo "[audit-generated][BLOCKED_ENV] FD_OPEN_DATA_MCP_DATABASE_URL 未设置" >&2; exit 2; fi
if ! command -v psql >/dev/null 2>&1; then echo "[audit-generated][BLOCKED_ENV] 本机无 psql" >&2; exit 2; fi

psql "${DATABASE_URL}" -t -A -F',' -c "
WITH stats AS (
  SELECT 'contracts' AS table_name, COUNT(*) AS row_count,
         MD5(STRING_AGG(MD5(content::text), '' ORDER BY id)) AS content_checksum FROM contracts
  UNION ALL SELECT 'contract_reviews', COUNT(*),
         MD5(STRING_AGG(MD5(report::text), '' ORDER BY id)) FROM contract_reviews
  UNION ALL SELECT 'case_analyses', COUNT(*),
         MD5(STRING_AGG(MD5(analysis::text), '' ORDER BY id)) FROM case_analyses
)
SELECT json_agg(to_jsonb(stats)) FROM stats;" | jq .
