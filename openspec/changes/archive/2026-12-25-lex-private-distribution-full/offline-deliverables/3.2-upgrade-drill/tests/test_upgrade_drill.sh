#!/usr/bin/env bash
# 3.2 upgrade-drill.sh 的 run_step 退出码契约回归（不需要 docker/psql）。
#
# 判据：compare-audit 的 exit 1 是「有数据差异」的合法判定，演练必须继续
# （旧口径把它当脚本失败中止，真差异永远走不到回退验证与报告渲染）。
#
# 跑法: bash offline-deliverables/3.2-upgrade-drill/tests/test_upgrade_drill.sh
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DRILL_DIR="$(cd "${HERE}/.." && pwd)"
DRILL="${DRILL_DIR}/scripts/upgrade-drill.sh"
TMP="$(mktemp -d)"
trap 'rm -rf "${TMP}"' EXIT

pass=0
fail=0
check() { # $1 描述 $2 条件(0=通过)
    if [[ "$2" -eq 0 ]]; then
        pass=$((pass + 1)); printf 'ok   %s\n' "$1"
    else
        fail=$((fail + 1)); printf 'FAIL %s\n' "$1"
    fi
}

# 1) 缺前置（无 docker/psql 或 bundle 目录）时如实 BLOCKED_ENV(2)，不伪造演练
mkdir -p "${TMP}/n" "${TMP}/n1"
PATH_SAVE="${PATH}"
ANODYNE="${TMP}/bin"
mkdir -p "${ANODYNE}"
# 造一个只剩 coreutils 的 PATH：隐藏 docker/psql/jq 等演练前置
for util in bash sed awk grep cat date mktemp mkdir rm dirname basename printf env sh python3 find sort head tail tr wc cp mv chmod ln readlink; do
    p="$(command -v "${util}" 2>/dev/null)" && ln -sf "${p}" "${ANODYNE}/${util}"
done
PATH="${ANODYNE}" bash "${DRILL}" "${TMP}/n" "${TMP}/n1" >/dev/null 2>&1
rc=$?
[[ ${rc} -eq 2 ]]
check "missing prerequisites exit 2 (BLOCKED_ENV)" $?

# 2) run_step 默认只认 exit 0：把函数体抽出成独立片段再喂假命令验证
#    （脚本整体入口就是前置检查，直接跑不到 run_step 后段）
sed -n '/^run_step() {/,/^}/p' "${DRILL}" > "${TMP}/run_step.sh"
grep -q 'run_step() {' "${TMP}/run_step.sh" && grep -q 'ok_codes' "${TMP}/run_step.sh"
check "run_step extracted for probing" $?

probe() { # $1 允许的退出码集合 $2 假命令退出码 → 打印 run_step 的退出码
    # 假命令必须是子进程（`bash -c 'exit N'`）——直接 eval "exit N" 会连探针 shell
    # 一起退出，测到的是探针本身而不是 run_step 的判定。
    bash -c '
        set -uo pipefail
        REPORT_DIR="'"${TMP}"'"
        DRY_RUN=false
        . "'"${TMP}"'/run_step.sh"
        run_step "probe" "bash -c \"exit '"$2"'\" " "'"$1"'"
    ' >/dev/null 2>&1
    echo $?
}

[[ "$(probe '0' 0)" -eq 0 ]]
check "run_step passes on exit 0" $?
[[ "$(probe '0' 1)" -eq 1 ]]
check "run_step aborts on unexpected exit 1" $?
[[ "$(probe '0,1' 1)" -eq 0 ]]
check "run_step continues when exit 1 is a declared verdict" $?
[[ "$(probe '0,1' 2)" -eq 1 ]]
check "run_step still aborts on undeclared exit 2" $?

# 3) 真实接线：六处 compare-audit 调用都声明了 0,1
n="$(grep -c 'compare-audit\.py.*"0,1"' "${DRILL}")"
[[ "${n}" -eq 6 ]]
check "all six compare-audit steps allow exit 1 (got ${n})" $?

# 4) 对账脚本里的数据库 URL 不得是字面占位：旧口径写 `FD_OPEN_DATA_MCP_DATABASE_URL=…`，
#    U+2026 会被原样传给 psql（演练在真机上第一个对账步骤就报连接失败）。
if grep -q '…' "${DRILL}"; then
    check "no literal U+2026 placeholder in drill script" 1
else
    check "no literal U+2026 placeholder in drill script" 0
fi

# 5) 前置检查必须点名缺失的 migrations 脚本与 DB URL：旧口径两者都不查，
#    真机演练跑到第 8 步才「步骤失败(exit 127)」，看不出缺的是包装还是脚本。
STUB="${TMP}/stubbin"
mkdir -p "${STUB}"
for util in bash sed awk grep cat date mktemp mkdir rm dirname basename printf env sh find sort head tail tr wc cp mv chmod ln readlink python3; do
    p="$(command -v "${util}" 2>/dev/null)" && ln -sf "${p}" "${STUB}/${util}"
done
for fake in docker psql jq tar gzip; do
    printf '#!/bin/bash\nexit 0\n' > "${STUB}/${fake}"; chmod +x "${STUB}/${fake}"
done
out="$(PATH="${STUB}" bash "${DRILL}" "${TMP}/n" "${TMP}/n1" 2>&1)"; rc=$?
[[ ${rc} -eq 2 ]] && grep -q 'run-migrations\.sh' <<<"${out}" && grep -q 'FD_OPEN_DATA_MCP_DATABASE_URL' <<<"${out}"
check "precheck names missing migrations script and DB URL" $?

# 6) 给齐前置后仍要能识别「migrations 脚本缺失」而不是跑半截（不真起 docker：
#    仅验证前置放行后脚本会先拒绝缺件）
mkdir -p "${TMP}/n/scripts" "${TMP}/n1/scripts"
printf 'services: {}\n' > "${TMP}/n/docker-compose.yaml"
printf 'services: {}\n' > "${TMP}/n1/docker-compose.yaml"
printf 'PG_PASSWORD=x\n' > "${TMP}/n/.env"
out="$(PATH="${STUB}" FD_OPEN_DATA_MCP_DATABASE_URL=postgres://stub bash "${DRILL}" "${TMP}/n" "${TMP}/n1" 2>&1)"; rc=$?
[[ ${rc} -ne 0 ]] && ! grep -q '\[STEP\] 运行 DB 迁移' <<<"${out}"
check "drill refuses to run migrations that do not exist" $?

echo "----"
echo "shell_assertions=$((pass + fail)) failed=${fail}"
[[ ${fail} -eq 0 ]]
