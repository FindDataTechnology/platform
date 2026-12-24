# 重装式升级演练设计（task 3.2）

> 版本 N→N+1 升级演练；验收：升级后三类客户数据逐类对账完整保留；旧版本 bundle 可回退。

---

## 1. 升级演练脚本骨架

**文件**: `scripts/upgrade-drill.sh`

```bash
#!/usr/bin/env bash
# lex-private-distribution 重装式升级演练
# 用法: ./upgrade-drill.sh <N_bundle_path> <N+1_bundle_path> [--dry-run]
# 产出: reports/3.2-upgrade-drill.md

set -euo pipefail

N_BUNDLE="${1:-}"
N1_BUNDLE="${2:-}"
DRY_RUN="${3:-}"

if [[ -z "${N_BUNDLE}" || -z "${N1_BUNDLE}" ]]; then
    echo "Usage: $0 <N_bundle_dir> <N+1_bundle_dir> [--dry-run]" >&2
    exit 1
fi

TIMESTAMP="$(date -u +%Y%m%d-%H%M%S)"
REPORT_DIR="reports/upgrade-drill-${TIMESTAMP}"
mkdir -p "${REPORT_DIR}"

REPORT_FILE="${REPORT_DIR}/3.2-upgrade-drill.md"
LOG_FILE="${REPORT_DIR}/upgrade.log"

exec > >(tee -a "${LOG_FILE}") 2>&1

echo "# 重装式升级演练报告"
echo ""
echo "**演练时间**: $(date -u +"%Y-%m-%d %H:%M:%S UTC")"
echo "**N 版本**: ${N_BUNDLE}"
echo "**N+1 版本**: ${N1_BUNDLE}"
echo "**演练模式**: ${DRY_RUN:-实演}"
echo ""

# ========== 辅助函数 ==========

log() { echo "[$(date -u +%H:%M:%S)] $*"; }
fail() { echo "[FAIL] $*"; exit 1; }
pass() { echo "[PASS] $*"; }

run_step() {
    local step_name="$1"
    local cmd="$2"
    log "STEP: ${step_name}"
    if [[ "${DRY_RUN}" == "--dry-run" ]]; then
        echo "  [DRY-RUN] ${cmd}"
        return 0
    fi
    if eval "${cmd}"; then
        pass "${step_name}"
        return 0
    else
        fail "${step_name}"
    fi
}

# ========== 0. 环境检查 ==========

log "=== 0. 环境检查 ==="
run_step "检查 N 版本 bundle 存在" "[[ -d '${N_BUNDLE}' && -f '${N_BUNDLE}/docker-compose.yaml' ]]"
run_step "检查 N+1 版本 bundle 存在" "[[ -d '${N1_BUNDLE}' && -f '${N1_BUNDLE}/docker-compose.yaml' ]]"
run_step "检查 docker-compose 可用" "command -v docker-compose >/dev/null"
run_step "检查 jq 可用（JSON 解析）" "command -v jq >/dev/null"
run_step "检查 psql 可用（数据库对账）" "command -v psql >/dev/null"

# ========== 1. 启动 N 版本并准备测试数据 ==========

log "=== 1. 启动 N 版本并准备测试数据 ==="

cd "${N_BUNDLE}"

run_step "加载 N 版本环境变量" "[[ -f .env ]] && source .env || echo 'WARN: .env not found'"
run_step "启动 N 版本服务" "docker-compose up -d"
run_step "等待 N 版本服务健康" "./scripts/wait-healthy.sh 300"

# 记录 N 版本数据基线
log "记录 N 版本数据基线..."
run_step "对账：语料数据" "./scripts/audit-corpus.sh > ${REPORT_DIR}/corpus_N_baseline.json"
run_step "对账：生成物数据" "./scripts/audit-generated.sh > ${REPORT_DIR}/generated_N_baseline.json"
run_step "对账：配置数据" "./scripts/audit-config.sh > ${REPORT_DIR}/config_N_baseline.json"

# ========== 2. 执行升级 ==========

log "=== 2. 执行升级 N → N+1 ==="

# 2.1 备份 N 版本关键数据
run_step "备份 N 版本数据卷" "./scripts/backup-volumes.sh ${REPORT_DIR}/backup_N"
run_step "备份 N 版本配置" "cp .env ${REPORT_DIR}/.env.N"
run_step "备份 N 版本 docker-compose" "cp docker-compose.yaml ${REPORT_DIR}/docker-compose.N.yaml"

# 2.2 停止 N 版本服务（保留数据卷）
run_step "停止 N 版本服务" "docker-compose down --remove-orphans"

# 2.3 切换到 N+1 版本
cd "${N1_BUNDLE}"

run_step "准备 N+1 版本环境变量" "[[ -f .env ]] || cp ${REPORT_DIR}/.env.N .env"
run_step "渲染 N+1 docker-compose" "./scripts/render-compose.sh"

# 2.4 启动 N+1 版本（数据卷自动复用）
run_step "启动 N+1 版本服务" "docker-compose up -d"
run_step "等待 N+1 版本服务健康" "./scripts/wait-healthy.sh 300"

# 2.5 运行迁移脚本（如有 schema 变更）
run_step "运行数据库迁移" "./scripts/run-migrations.sh"

# ========== 3. 升级后对账 ==========

log "=== 3. 升级后三类数据逐类对账 ==="

run_step "对账：语料数据" "./scripts/audit-corpus.sh > ${REPORT_DIR}/corpus_N1_post.json"
run_step "对账：生成物数据" "./scripts/audit-generated.sh > ${REPORT_DIR}/generated_N1_post.json"
run_step "对账：配置数据" "./scripts/audit-config.sh > ${REPORT_DIR}/config_N1_post.json"

# 对比基线
run_step "语料对比" "python3 ${SCRIPT_DIR}/compare-audit.py corpus ${REPORT_DIR}/corpus_N_baseline.json ${REPORT_DIR}/corpus_N1_post.json > ${REPORT_DIR}/corpus_diff.json"
run_step "生成物对比" "python3 ${SCRIPT_DIR}/compare-audit.py generated ${REPORT_DIR}/generated_N_baseline.json ${REPORT_DIR}/generated_N1_post.json > ${REPORT_DIR}/generated_diff.json"
run_step "配置对比" "python3 ${SCRIPT_DIR}/compare-audit.py config ${REPORT_DIR}/config_N_baseline.json ${REPORT_DIR}/config_N1_post.json > ${REPORT_DIR}/config_diff.json"

# ========== 4. 回退验证 ==========

log "=== 4. 回退验证 N+1 → N ==="

run_step "停止 N+1 版本服务" "docker-compose down --remove-orphans"
run_step "恢复 N 版本配置" "cp ${REPORT_DIR}/docker-compose.N.yaml docker-compose.yaml"
run_step "恢复 N 版本环境变量" "cp ${REPORT_DIR}/.env.N .env"
run_step "启动 N 版本服务（回退）" "docker-compose up -d"
run_step "等待 N 版本服务健康" "./scripts/wait-healthy.sh 300"

run_step "回退后语料对账" "./scripts/audit-corpus.sh > ${REPORT_DIR}/corpus_rollback.json"
run_step "回退后生成物对账" "./scripts/audit-generated.sh > ${REPORT_DIR}/generated_rollback.json"
run_step "回退后配置对账" "./scripts/audit-config.sh > ${REPORT_DIR}/config_rollback.json"

run_step "回退语料对比" "python3 ${SCRIPT_DIR}/compare-audit.py corpus ${REPORT_DIR}/corpus_N_baseline.json ${REPORT_DIR}/corpus_rollback.json > ${REPORT_DIR}/corpus_rollback_diff.json"
run_step "回退生成物对比" "python3 ${SCRIPT_DIR}/compare-audit.py generated ${REPORT_DIR}/generated_N_baseline.json ${REPORT_DIR}/generated_rollback.json > ${REPORT_DIR}/generated_rollback_diff.json"
run_step "回退配置对比" "python3 ${SCRIPT_DIR}/compare-audit.py config ${REPORT_DIR}/config_N_baseline.json ${REPORT_DIR}/config_rollback.json > ${REPORT_DIR}/config_rollback_diff.json"

# ========== 5. 生成报告 ==========

log "=== 5. 生成演练报告 ==="

cat > "${REPORT_FILE}" <<'REPORT_EOF'
# 重装式升级演练报告

## 1. 演练概要
- **演练时间**: {{TIMESTAMP}}
- **N 版本**: {{N_BUNDLE}}
- **N+1 版本**: {{N1_BUNDLE}}
- **演练模式**: {{DRY_RUN}}

## 2. 升级前基线（N 版本）
### 2.1 语料数据
- 总条目数: {{CORPUS_N_TOTAL}}
- 校验和: {{CORPUS_N_CHECKSUM}}

### 2.2 生成物数据
- 合同数: {{GENERATED_N_CONTRACTS}}
- 评审报告数: {{GENERATED_N_REVIEWS}}
- 校验和: {{GENERATED_N_CHECKSUM}}

### 2.3 配置数据
- 配置项数: {{CONFIG_N_COUNT}}
- 关键配置 hash: {{CONFIG_N_HASH}}

## 3. 升级过程
- 备份耗时: {{BACKUP_DURATION}}s
- 停机窗口: {{DOWNTIME_WINDOW}}s
- 迁移脚本耗时: {{MIGRATION_DURATION}}s
- 启动 N+1 耗时: {{STARTUP_DURATION}}s

## 4. 升级后对账（N+1 版本）
### 4.1 语料数据
- 总条目数: {{CORPUS_N1_TOTAL}} (预期: {{CORPUS_N_TOTAL}})
- 校验和: {{CORPUS_N1_CHECKSUM}} (预期: {{CORPUS_N_CHECKSUM}})
- **结果**: {{CORPUS_VERDICT}}

### 4.2 生成物数据
- 合同数: {{GENERATED_N1_CONTRACTS}} (预期: {{GENERATED_N_CONTRACTS}})
- 评审报告数: {{GENERATED_N1_REVIEWS}} (预期: {{GENERATED_N_REVIEWS}})
- 校验和: {{GENERATED_N1_CHECKSUM}} (预期: {{GENERATED_N_CHECKSUM}})
- **结果**: {{GENERATED_VERDICT}}

### 4.3 配置数据
- 配置项数: {{CONFIG_N1_COUNT}} (预期: {{CONFIG_N_COUNT}})
- 关键配置 hash: {{CONFIG_N1_HASH}} (预期: {{CONFIG_N_HASH}})
- **结果**: {{CONFIG_VERDICT}}

## 5. 回退验证
- 回退耗时: {{ROLLBACK_DURATION}}s
- 回退后语料: {{CORPUS_ROLLBACK_VERDICT}}
- 回退后生成物: {{GENERATED_ROLLBACK_VERDICT}}
- 回退后配置: {{CONFIG_ROLLBACK_VERDICT}}

## 6. 结论
- **升级数据完整性**: {{UPGRADE_INTEGRITY}}
- **回退可用性**: {{ROLLBACK_VIABILITY}}
- **整体判定**: {{OVERALL_VERDICT}}

## 7. 差异详情（如有）
{{DIFF_DETAILS}}
REPORT_EOF

# TODO: 用实际数据填充报告模板
python3 "${SCRIPT_DIR}/render-report.py" "${REPORT_DIR}" "${REPORT_FILE}"

log "=== 演练完成 ==="
log "报告: ${REPORT_FILE}"
log "日志: ${LOG_FILE}"
```

---

## 2. 对账脚本骨架

**文件**: `scripts/audit-corpus.sh`

```bash
#!/usr/bin/env bash
# 语料数据对账：输出 JSON，供 compare-audit.py 使用
# 依赖: FD_OPEN_DATA_MCP_DATABASE_URL 环境变量

set -euo pipefail

DATABASE_URL="${FD_OPEN_DATA_MCP_DATABASE_URL:-}"
if [[ -z "${DATABASE_URL}" ]]; then
    echo "ERROR: FD_OPEN_DATA_MCP_DATABASE_URL not set" >&2
    exit 1
fi

# 查询语料表统计
psql "${DATABASE_URL}" -t -A -F',' -c "
WITH stats AS (
    SELECT
        'law_chunks' AS table_name,
        COUNT(*) AS row_count,
        MD5(STRING_AGG(MD5(content::text), '' ORDER BY chunk_id)) AS content_checksum,
        MIN(created_at) AS oldest,
        MAX(created_at) AS newest
    FROM law_chunks
    UNION ALL
    SELECT
        'guide_cases_chunks',
        COUNT(*),
        MD5(STRING_AGG(MD5(content::text), '' ORDER BY chunk_id)),
        MIN(created_at),
        MAX(created_at)
    FROM guide_cases_chunks
    UNION ALL
    SELECT
        'wenshu_chunks',
        COUNT(*),
        MD5(STRING_AGG(MD5(content::text), '' ORDER BY chunk_id)),
        MIN(created_at),
        MAX(created_at)
    FROM wenshu_chunks
)
SELECT json_agg(to_jsonb(stats)) FROM stats;
" | jq .
```

**文件**: `scripts/audit-generated.sh`

```bash
#!/usr/bin/env bash
# 生成物数据对账

set -euo pipefail

DATABASE_URL="${FD_OPEN_DATA_MCP_DATABASE_URL:-}"
if [[ -z "${DATABASE_URL}" ]]; then
    echo "ERROR: FD_OPEN_DATA_MCP_DATABASE_URL not set" >&2
    exit 1
fi

psql "${DATABASE_URL}" -t -A -F',' -c "
WITH stats AS (
    SELECT
        'contracts' AS table_name,
        COUNT(*) AS row_count,
        MD5(STRING_AGG(MD5(content::text), '' ORDER BY id)) AS content_checksum
    FROM contracts
    UNION ALL
    SELECT
        'contract_reviews',
        COUNT(*),
        MD5(STRING_AGG(MD5(report::text), '' ORDER BY id))
    FROM contract_reviews
    UNION ALL
    SELECT
        'case_analyses',
        COUNT(*),
        MD5(STRING_AGG(MD5(analysis::text), '' ORDER BY id))
    FROM case_analyses
)
SELECT json_agg(to_jsonb(stats)) FROM stats;
" | jq .
```

**文件**: `scripts/audit-config.sh`

```bash
#!/usr/bin/env bash
# 配置数据对账

set -euo pipefail

DATABASE_URL="${FD_OPEN_DATA_MCP_DATABASE_URL:-}"
if [[ -z "${DATABASE_URL}" ]]; then
    echo "ERROR: FD_OPEN_DATA_MCP_DATABASE_URL not set" >&2
    exit 1
fi

# 关键配置表
psql "${DATABASE_URL}" -t -A -F',' -c "
WITH config_stats AS (
    SELECT
        'system_config' AS table_name,
        COUNT(*) AS row_count,
        MD5(STRING_AGG(MD5(key || '=' || value), '' ORDER BY key)) AS config_hash
    FROM system_config
    UNION ALL
    SELECT
        'tenant_config',
        COUNT(*),
        MD5(STRING_AGG(MD5(tenant_id || '=' || key || '=' || value), '' ORDER BY tenant_id, key))
    FROM tenant_config
    UNION ALL
    SELECT
        'fleet_config',
        COUNT(*),
        MD5(STRING_AGG(MD5(fleet_id || '=' || key || '=' || value), '' ORDER BY fleet_id, key))
    FROM fleet_config
)
SELECT json_agg(to_jsonb(config_stats)) FROM config_stats;
" | jq .
```

---

## 3. 对比脚本

**文件**: `scripts/compare-audit.py`

```python
#!/usr/bin/env python3
"""
对比两次审计结果，输出差异 JSON
用法: python3 compare-audit.py <type> <baseline.json> <current.json> > diff.json
"""
import json
import sys
from typing import Any, Dict, List


def compare_lists(baseline: List[Dict], current: List[Dict], key_field: str) -> Dict[str, Any]:
    """按 key_field 对比两个列表"""
    base_map = {item[key_field]: item for item in baseline}
    curr_map = {item[key_field]: item for item in current}

    all_keys = set(base_map.keys()) | set(curr_map.keys())

    added = [k for k in all_keys if k in curr_map and k not in base_map]
    removed = [k for k in all_keys if k in base_map and k not in curr_map]
    changed = []
    unchanged = []

    for k in all_keys:
        if k in base_map and k in curr_map:
            if base_map[k] == curr_map[k]:
                unchanged.append(k)
            else:
                changed.append({
                    "key": k,
                    "baseline": base_map[k],
                    "current": curr_map[k],
                    "diff": {k2: (base_map[k].get(k2), curr_map[k].get(k2))
                             for k2 in set(base_map[k].keys()) | set(curr_map[k].keys())
                             if base_map[k].get(k2) != curr_map[k].get(k2)}
                })

    return {
        "summary": {
            "baseline_count": len(base_map),
            "current_count": len(curr_map),
            "added": len(added),
            "removed": len(removed),
            "changed": len(changed),
            "unchanged": len(unchanged),
        },
        "added": added,
        "removed": removed,
        "changed": changed,
    }


def main():
    if len(sys.argv) != 4:
        print("Usage: compare-audit.py <type> <baseline.json> <current.json>", file=sys.stderr)
        sys.exit(1)

    audit_type = sys.argv[1]
    baseline_file = sys.argv[2]
    current_file = sys.argv[3]

    with open(baseline_file) as f:
        baseline = json.load(f)
    with open(current_file) as f:
        current = json.load(f)

    # 根据类型选择对比键
    key_field = "table_name"  # 所有审计脚本都用 table_name 作为主键

    result = compare_lists(baseline, current, key_field)

    # 判定
    verdict = "PASS" if result["summary"]["added"] == 0 and result["summary"]["removed"] == 0 and result["summary"]["changed"] == 0 else "FAIL"

    output = {
        "audit_type": audit_type,
        "verdict": verdict,
        "summary": result["summary"],
        "details": {
            "added": result["added"],
            "removed": result["removed"],
            "changed": result["changed"],
        }
    }

    print(json.dumps(output, indent=2))
    sys.exit(0 if verdict == "PASS" else 1)


if __name__ == "__main__":
    main()
```

---

## 4. 报告渲染脚本

**文件**: `scripts/render-report.py`

```python
#!/usr/bin/env python3
"""
从对账结果渲染最终报告
"""
import json
import sys
from pathlib import Path


def load_json(path: Path) -> dict:
    if path.exists():
        with open(path) as f:
            return json.load(f)
    return {}


def extract_summary(diff: dict) -> dict:
    return diff.get("summary", {})


def main():
    if len(sys.argv) != 3:
        print("Usage: render-report.py <report_dir> <template_file>", file=sys.stderr)
        sys.exit(1)

    report_dir = Path(sys.argv[1])
    template_file = Path(sys.argv[2])

    template = template_file.read_text()

    # 读取所有对账结果
    corpus_N = load_json(report_dir / "corpus_N_baseline.json")
    corpus_N1 = load_json(report_dir / "corpus_N1_post.json")
    corpus_diff = load_json(report_dir / "corpus_diff.json")

    generated_N = load_json(report_dir / "generated_N_baseline.json")
    generated_N1 = load_json(report_dir / "generated_N1_post.json")
    generated_diff = load_json(report_dir / "generated_diff.json")

    config_N = load_json(report_dir / "config_N_baseline.json")
    config_N1 = load_json(report_dir / "config_N1_post.json")
    config_diff = load_json(report_dir / "config_diff.json")

    # 提取关键指标（简化版，实际需解析审计 JSON 结构）
    def get_total(data, table="law_chunks"):
        for item in data:
            if item.get("table_name") == table:
                return item.get("row_count", 0)
        return 0

    def get_checksum(data, table="law_chunks"):
        for item in data:
            if item.get("table_name") == table:
                return item.get("content_checksum", "")
        return ""

    # 语料
    corpus_N_total = sum(item.get("row_count", 0) for item in corpus_N)
    corpus_N1_total = sum(item.get("row_count", 0) for item in corpus_N1)
    corpus_N_checksum = "combined-" + "-".join(item.get("content_checksum", "") for item in corpus_N)
    corpus_N1_checksum = "combined-" + "-".join(item.get("content_checksum", "") for item in corpus_N1)
    corpus_verdict = corpus_diff.get("verdict", "UNKNOWN")

    # 生成物
    generated_N_contracts = next((item.get("row_count", 0) for item in generated_N if item.get("table_name") == "contracts"), 0)
    generated_N_reviews = next((item.get("row_count", 0) for item in generated_N if item.get("table_name") == "contract_reviews"), 0)
    generated_N1_contracts = next((item.get("row_count", 0) for item in generated_N1 if item.get("table_name") == "contracts"), 0)
    generated_N1_reviews = next((item.get("row_count", 0) for item in generated_N1 if item.get("table_name") == "contract_reviews"), 0)
    generated_N_checksum = "combined-" + "-".join(item.get("content_checksum", "") for item in generated_N)
    generated_N1_checksum = "combined-" + "-".join(item.get("content_checksum", "") for item in generated_N1)
    generated_verdict = generated_diff.get("verdict", "UNKNOWN")

    # 配置
    config_N_count = sum(item.get("row_count", 0) for item in config_N)
    config_N1_count = sum(item.get("row_count", 0) for item in config_N1)
    config_N_hash = "combined-" + "-".join(item.get("config_hash", "") for item in config_N)
    config_N1_hash = "combined-" + "-".join(item.get("config_hash", "") for item in config_N1)
    config_verdict = config_diff.get("verdict", "UNKNOWN")

    # 回退
    corpus_rollback_diff = load_json(report_dir / "corpus_rollback_diff.json")
    generated_rollback_diff = load_json(report_dir / "generated_rollback_diff.json")
    config_rollback_diff = load_json(report_dir / "config_rollback_diff.json")

    corpus_rollback_verdict = corpus_rollback_diff.get("verdict", "UNKNOWN")
    generated_rollback_verdict = generated_rollback_diff.get("verdict", "UNKNOWN")
    config_rollback_verdict = config_rollback_diff.get("verdict", "UNKNOWN")

    # 整体判定
    upgrade_integrity = "PASS" if corpus_verdict == "PASS" and generated_verdict == "PASS" and config_verdict == "PASS" else "FAIL"
    rollback_viability = "PASS" if corpus_rollback_verdict == "PASS" and generated_rollback_verdict == "PASS" and config_rollback_verdict == "PASS" else "FAIL"
    overall = "PASS" if upgrade_integrity == "PASS" and rollback_viability == "PASS" else "FAIL"

    # 差异详情
    diff_details = ""
    for name, diff in [("语料", corpus_diff), ("生成物", generated_diff), ("配置", config_diff)]:
        if diff.get("verdict") == "FAIL":
            diff_details += f"\n### {name} 差异\n"
            diff_details += f"- 新增: {diff['summary']['added']}\n"
            diff_details += f"- 删除: {diff['summary']['removed']}\n"
            diff_details += f"- 变更: {diff['summary']['changed']}\n"
            for change in diff["details"]["changed"][:5]:  # 只显示前 5 个
                diff_details += f"  - {change['key']}: {change['diff']}\n"

    if not diff_details:
        diff_details = "无差异。"

    # 渲染
    rendered = template.replace("{{TIMESTAMP}}", "$(date -u +"%Y-%m-%d %H:%M:%S UTC")") \
        .replace("{{N_BUNDLE}}", "N_BUNDLE_PATH") \
        .replace("{{N1_BUNDLE}}", "N1_BUNDLE_PATH") \
        .replace("{{DRY_RUN}}", "DRY_RUN_MODE") \
        .replace("{{CORPUS_N_TOTAL}}", str(corpus_N_total)) \
        .replace("{{CORPUS_N_CHECKSUM}}", corpus_N_checksum) \
        .replace("{{CORPUS_N1_TOTAL}}", str(corpus_N1_total)) \
        .replace("{{CORPUS_N1_CHECKSUM}}", corpus_N1_checksum) \
        .replace("{{CORPUS_VERDICT}}", corpus_verdict) \
        .replace("{{GENERATED_N_CONTRACTS}}", str(generated_N_contracts)) \
        .replace("{{GENERATED_N_REVIEWS}}", str(generated_N_reviews)) \
        .replace("{{GENERATED_N_CHECKSUM}}", generated_N_checksum) \
        .replace("{{GENERATED_N1_CONTRACTS}}", str(generated_N1_contracts)) \
        .replace("{{GENERATED_N1_REVIEWS}}", str(generated_N1_reviews)) \
        .replace("{{GENERATED_N1_CHECKSUM}}", generated_N1_checksum) \
        .replace("{{GENERATED_VERDICT}}", generated_verdict) \
        .replace("{{CONFIG_N_COUNT}}", str(config_N_count)) \
        .replace("{{CONFIG_N_HASH}}", config_N_hash) \
        .replace("{{CONFIG_N1_COUNT}}", str(config_N1_count)) \
        .replace("{{CONFIG_N1_HASH}}", config_N1_hash) \
        .replace("{{CONFIG_VERDICT}}", config_verdict) \
        .replace("{{CORPUS_ROLLBACK_VERDICT}}", corpus_rollback_verdict) \
        .replace("{{GENERATED_ROLLBACK_VERDICT}}", generated_rollback_verdict) \
        .replace("{{CONFIG_ROLLBACK_VERDICT}}", config_rollback_verdict) \
        .replace("{{UPGRADE_INTEGRITY}}", upgrade_integrity) \
        .replace("{{ROLLBACK_VIABILITY}}", rollback_viability) \
        .replace("{{OVERALL_VERDICT}}", overall) \
        .replace("{{DIFF_DETAILS}}", diff_details)

    template_file.write_text(rendered)
    print(f"Report rendered to {template_file}")


if __name__ == "__main__":
    main()
```

---

## 5. 对账清单模板（对应 task 3.2 验收条件）

| 数据类别 | 对账项 | N 版本基线 | N+1 版本升级后 | 回退后 | 判定标准 |
|---|---|---|---|---|---|
| **语料** | law_chunks 行数 | {{N}} | =N | =N | 行数不变、校验和一致 |
|  | guide_cases_chunks 行数 | {{N}} | =N | =N | 行数不变、校验和一致 |
|  | wenshu_chunks 行数 | {{N}} | =N | =N | 行数不变、校验和一致 |
|  | 内容校验和 | {{SHA256}} | 相同 | 相同 | MD5(content) 聚合一致 |
| **生成物** | contracts 行数 | {{N}} | =N | =N | 行数不变、校验和一致 |
|  | contract_reviews 行数 | {{N}} | =N | =N | 行数不变、校验和一致 |
|  | case_analyses 行数 | {{N}} | =N | =N | 行数不变、校验和一致 |
|  | 内容校验和 | {{SHA256}} | 相同 | 相同 | MD5(content) 聚合一致 |
| **配置** | system_config 项数 | {{N}} | =N | =N | 项数不变、关键配置 hash 一致 |
|  | tenant_config 项数 | {{N}} | =N | =N | 项数不变、关键配置 hash 一致 |
|  | fleet_config 项数 | {{N}} | =N | =N | 项数不变、关键配置 hash 一致 |
|  | 关键配置聚合 hash | {{SHA256}} | 相同 | 相同 | key=value 聚合 MD5 一致 |

---

## 6. 报告模板（`reports/3.2-upgrade-drill.md` 结构）

见 `upgrade-drill.sh` 中的 `REPORT_EOF` 部分，包含：
1. 演练概要
2. 升级前基线（三类数据）
3. 升级过程耗时统计
4. 升级后对账（逐类 PASS/FAIL）
5. 回退验证
6. 结论（升级数据完整性、回退可用性、整体判定）
7. 差异详情（如有）
