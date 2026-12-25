#!/usr/bin/env bash
# lex-private-distribution 重装式升级演练（N → N+1）。
# 用法: ./upgrade-drill.sh <N_bundle_dir> <N+1_bundle_dir> [--dry-run]
# 产出: reports/3.2-upgrade-drill.md + 对账 JSON。
# 门槛: 缺 docker/compose/psql 或 N/N1 bundle 实物时，如实退出 BLOCKED_ENV(2)，不伪造升级结果。
set -uo pipefail

N_BUNDLE="${1:-}"
N1_BUNDLE="${2:-}"
DRY_RUN=false
[[ "${3:-}" == "--dry-run" ]] && DRY_RUN=true

BLOCKED=""
add_blocked() { BLOCKED="${BLOCKED}$1
"; }
[[ -z "${N_BUNDLE}" || -z "${N1_BUNDLE}" ]] && add_blocked "N/N+1 bundle 路径未给"
[[ -n "${N_BUNDLE}" && ! -d "${N_BUNDLE}" ]] && add_blocked "N bundle 目录不存在: ${N_BUNDLE}"
[[ -n "${N1_BUNDLE}" && ! -d "${N1_BUNDLE}" ]] && add_blocked "N+1 bundle 目录不存在: ${N1_BUNDLE}"
command -v docker >/dev/null 2>&1 || add_blocked "docker daemon"
command -v psql >/dev/null 2>&1 || add_blocked "psql(数据库对账)"
command -v jq >/dev/null 2>&1 || add_blocked "jq"
[[ -z "${FD_OPEN_DATA_MCP_DATABASE_URL:-}" ]] && add_blocked "FD_OPEN_DATA_MCP_DATABASE_URL(三类对账都依赖它)"
MIGRATIONS="${N1_BUNDLE:-<N+1 未给>}/scripts/run-migrations.sh"
if [[ -n "${N1_BUNDLE}" && -d "${N1_BUNDLE}" && ! -f "${MIGRATIONS}" ]]; then
    add_blocked "N+1 bundle 缺迁移脚本: ${MIGRATIONS}"
fi

if [[ -n "${BLOCKED}" ]]; then
    echo "[upgrade-drill][BLOCKED_ENV] 缺少演练前置:" >&2
    while IFS= read -r b; do [[ -n "${b}" ]] && echo "  - ${b}" >&2; done <<< "${BLOCKED}"
    echo "[upgrade-drill] 解除条件: 具备 N 版 bundle 实例 + 已积累客户数据(语料/生成物/配置)，" >&2
    echo "  在可运行 docker/compose 与 psql 的隔离环境；N+1 bundle 由 3.1 构建产出。" >&2
    echo "[upgrade-drill] 持有人: box/实例持有人(提供 N 实例+数据) + 本 lane(脚本/对账/报告)。" >&2
    exit 2
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TIMESTAMP="$(date -u +%Y%m%d-%H%M%S)"
REPORT_DIR="reports/upgrade-drill-${TIMESTAMP}"
mkdir -p "${REPORT_DIR}"
echo "[upgrade-drill] 报告目录: ${REPORT_DIR}  dry-run=${DRY_RUN}"

run_step() {
    local name="$1" cmd="$2" ok_codes="${3:-0}"
    echo "[STEP] ${name}"
    if [[ "${DRY_RUN}" == true ]]; then echo "  [DRY-RUN] ${cmd}"; return 0; fi
    eval "${cmd}"
    local rc=$?
    # compare-audit 的 exit 1 是「有差异」的合法判定，不是脚本错误：演练必须继续
    # 走回退验证并渲染报告（旧口径把它当失败中止，真差异永远出不了报告）。
    if [[ ",${ok_codes}," != *",${rc},"* ]]; then
        echo "[upgrade-drill][FAIL] 步骤失败(exit ${rc})，演练中止: ${name}" >&2
        echo "[upgrade-drill] 已执行步骤的产物保留在 ${REPORT_DIR}；不得据此判定升级成功。" >&2
        exit 1
    fi
    return 0
}

# 1. N 版基线
run_step "加载 N 版环境" "[[ -f '${N_BUNDLE}/.env' ]]"
run_step "启动 N 版服务" "docker compose -f '${N_BUNDLE}/docker-compose.yaml' up -d"
run_step "语料基线对账"  "bash '${SCRIPT_DIR}/audit-corpus.sh' > ${REPORT_DIR}/corpus_N_baseline.json"
run_step "生成物基线对账" "bash '${SCRIPT_DIR}/audit-generated.sh' > ${REPORT_DIR}/generated_N_baseline.json"
run_step "配置基线对账"   "bash '${SCRIPT_DIR}/audit-config.sh' > ${REPORT_DIR}/config_N_baseline.json"

# 2. 备份并升级到 N+1
run_step "备份 N 版数据卷与配置" "cp '${N_BUNDLE}/.env' ${REPORT_DIR}/.env.N; cp '${N_BUNDLE}/docker-compose.yaml' ${REPORT_DIR}/docker-compose.N.yaml"
run_step "停止 N 版(保留数据卷)" "docker compose -f '${N_BUNDLE}/docker-compose.yaml' down --remove-orphans"
run_step "启动 N+1 版(复用数据卷)" "docker compose -f '${N1_BUNDLE}/docker-compose.yaml' up -d"
run_step "运行 DB 迁移" "bash '${MIGRATIONS}'"

# 3. 升级后对账 + 对比
run_step "语料升级后对账"  "bash '${SCRIPT_DIR}/audit-corpus.sh' > ${REPORT_DIR}/corpus_N1_post.json"
run_step "生成物升级后对账" "bash '${SCRIPT_DIR}/audit-generated.sh' > ${REPORT_DIR}/generated_N1_post.json"
run_step "配置升级后对账"   "bash '${SCRIPT_DIR}/audit-config.sh' > ${REPORT_DIR}/config_N1_post.json"
run_step "语料对比"  "python3 '${SCRIPT_DIR}/compare-audit.py' corpus ${REPORT_DIR}/corpus_N_baseline.json ${REPORT_DIR}/corpus_N1_post.json > ${REPORT_DIR}/corpus_diff.json" "0,1"
run_step "生成物对比" "python3 '${SCRIPT_DIR}/compare-audit.py' generated ${REPORT_DIR}/generated_N_baseline.json ${REPORT_DIR}/generated_N1_post.json > ${REPORT_DIR}/generated_diff.json" "0,1"
run_step "配置对比"  "python3 '${SCRIPT_DIR}/compare-audit.py' config ${REPORT_DIR}/config_N_baseline.json ${REPORT_DIR}/config_N1_post.json > ${REPORT_DIR}/config_diff.json" "0,1"

# 4. 回退验证 N+1 → N
run_step "停止 N+1" "docker compose -f '${N1_BUNDLE}/docker-compose.yaml' down --remove-orphans"
run_step "恢复 N 版配置并启动" "cp ${REPORT_DIR}/docker-compose.N.yaml '${N_BUNDLE}/docker-compose.yaml'; docker compose -f '${N_BUNDLE}/docker-compose.yaml' up -d"
run_step "回退后语料对账"  "bash '${SCRIPT_DIR}/audit-corpus.sh' > ${REPORT_DIR}/corpus_rollback.json"
run_step "回退后生成物对账" "bash '${SCRIPT_DIR}/audit-generated.sh' > ${REPORT_DIR}/generated_rollback.json"
run_step "回退后配置对账"   "bash '${SCRIPT_DIR}/audit-config.sh' > ${REPORT_DIR}/config_rollback.json"

# 5. 回退后对比（回退可用性的判据：与 N 基线逐字段一致）
run_step "回退语料对比"  "python3 '${SCRIPT_DIR}/compare-audit.py' corpus ${REPORT_DIR}/corpus_N_baseline.json ${REPORT_DIR}/corpus_rollback.json > ${REPORT_DIR}/corpus_rollback_diff.json" "0,1"
run_step "回退生成物对比" "python3 '${SCRIPT_DIR}/compare-audit.py' generated ${REPORT_DIR}/generated_N_baseline.json ${REPORT_DIR}/generated_rollback.json > ${REPORT_DIR}/generated_rollback_diff.json" "0,1"
run_step "回退配置对比"   "python3 '${SCRIPT_DIR}/compare-audit.py' config ${REPORT_DIR}/config_N_baseline.json ${REPORT_DIR}/config_rollback.json > ${REPORT_DIR}/config_rollback_diff.json" "0,1"

echo "[upgrade-drill] 完成；渲染报告: python3 ${SCRIPT_DIR}/render-report.py ${REPORT_DIR} reports/3.2-upgrade-drill.md"
