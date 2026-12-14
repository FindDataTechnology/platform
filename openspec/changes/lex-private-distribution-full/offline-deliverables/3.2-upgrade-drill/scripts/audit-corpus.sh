#!/usr/bin/env bash
# 语料数据对账：输出 JSON 供 compare-audit.py。
# 依赖: FD_OPEN_DATA_MCP_DATABASE_URL + psql。缺任一 → 退出 BLOCKED_ENV(2)，不伪造计数。
set -uo pipefail
DATABASE_URL="${FD_OPEN_DATA_MCP_DATABASE_URL:-}"
if [[ -z "${DATABASE_URL}" ]]; then echo "[audit-corpus][BLOCKED_ENV] FD_OPEN_DATA_MCP_DATABASE_URL 未设置" >&2; exit 2; fi
if ! command -v psql >/dev/null 2>&1; then echo "[audit-corpus][BLOCKED_ENV] 本机无 psql，无法连库对账" >&2; exit 2; fi

psql "${DATABASE_URL}" -t -A -F',' -c "
WITH stats AS (
  SELECT 'law_chunks' AS table_name, COUNT(*) AS row_count,
         MD5(STRING_AGG(MD5(content::text), '' ORDER BY chunk_id)) AS content_checksum,
         MIN(created_at) AS oldest, MAX(created_at) AS newest FROM law_chunks
  UNION ALL SELECT 'guide_cases_chunks', COUNT(*),
         MD5(STRING_AGG(MD5(content::text), '' ORDER BY chunk_id)), MIN(created_at), MAX(created_at) FROM guide_cases_chunks
  UNION ALL SELECT 'wenshu_chunks', COUNT(*),
         MD5(STRING_AGG(MD5(content::text), '' ORDER BY chunk_id)), MIN(created_at), MAX(created_at) FROM wenshu_chunks
)
SELECT json_agg(to_jsonb(stats)) FROM stats;" | jq .
