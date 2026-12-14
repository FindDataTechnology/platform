#!/usr/bin/env bash
# 5.1 离线包脚本回归：坏包必须被拒、--check-only 不导入、compose 明文密钥必须被抓到。
# 跑法: bash offline-deliverables/5.1-offline-smoke/tests/test_offline_package.sh
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SMOKE_DIR="$(cd "${HERE}/.." && pwd)"
APPLY="${SMOKE_DIR}/scripts/apply-offline-incremental.sh"
SMOKE="${SMOKE_DIR}/scripts/run-offline-smoke.sh"
PKG_VALID="${SMOKE_DIR}/sample/pkg-valid"
PKG_BAD="${SMOKE_DIR}/sample/pkg-bad"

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

# 1) 好包 --check-only：校验通过且不导入
out="$(bash "${APPLY}" "${PKG_VALID}" --check-only 2>&1)"; rc=$?
[[ ${rc} -eq 0 ]] && echo "${out}" | grep -q "完整性校验通过"
check "good package --check-only exits 0" $?

# 2) 坏包 --check-only：exit 1 且明说校验失败
out="$(bash "${APPLY}" "${PKG_BAD}" --check-only 2>&1)"; rc=$?
[[ ${rc} -eq 1 ]] && echo "${out}" | grep -q "校验失败"
check "tampered package is rejected with exit 1" $?

# 3) 缺 manifest：exit 1
mkdir -p "${TMP}/empty-pkg"
out="$(bash "${APPLY}" "${TMP}/empty-pkg" --check-only 2>&1)"; rc=$?
[[ ${rc} -eq 1 ]] && echo "${out}" | grep -q "缺 manifest.json"
check "package without manifest is rejected" $?

# 4) 无参数：usage + exit 1
bash "${APPLY}" >/dev/null 2>&1; rc=$?
[[ ${rc} -eq 1 ]]
check "no args exits 1" $?

# 5) smoke：未给 --bad-package 时 SMK-12 必须是 BLOCKED（不能白拿 PASS）
mkdir -p "${TMP}/bundle"
printf 'services:\n  db:\n    image: postgres@sha256:%s\n' "$(printf 'a%.0s' {1..64})" > "${TMP}/bundle/docker-compose.yaml"
bash "${SMOKE}" "${TMP}/bundle" --report-out "${TMP}/r1.md" >/dev/null 2>&1
grep -q "| SMK-12 | 坏包拒绝 | BLOCKED |" "${TMP}/r1.md"
check "SMK-12 is BLOCKED without --bad-package" $?

# 6) smoke：给了坏包才记 PASS
bash "${SMOKE}" "${TMP}/bundle" --report-out "${TMP}/r2.md" --bad-package "${PKG_BAD}" >/dev/null 2>&1
grep -q "| SMK-12 | 坏包拒绝 | PASS |" "${TMP}/r2.md"
check "SMK-12 is PASS only after real rejection" $?

# 7) compose 明文密钥 → FAIL（原实现的 grep -q | grep -v 永远绿）
printf 'services:\n  db:\n    environment:\n      POSTGRES_PASSWORD: supersecret123\n' > "${TMP}/bundle/docker-compose.yaml"
bash "${SMOKE}" "${TMP}/bundle" --report-out "${TMP}/r3.md" >/dev/null 2>&1
grep -q "| SMK-20 | 密钥不硬编码 | FAIL |" "${TMP}/r3.md"
check "literal password in compose is FAIL" $?

# 8) _FILE 引用不算明文
printf 'services:\n  db:\n    environment:\n      POSTGRES_PASSWORD_FILE: /run/secrets/db\n' > "${TMP}/bundle/docker-compose.yaml"
bash "${SMOKE}" "${TMP}/bundle" --report-out "${TMP}/r4.md" >/dev/null 2>&1
grep -q "| SMK-20 | 密钥不硬编码 | PASS |" "${TMP}/r4.md"
check "_FILE reference is not a literal secret" $?

echo "----"
echo "shell_assertions=$((pass + fail)) failed=${fail}"
[[ ${fail} -eq 0 ]]
