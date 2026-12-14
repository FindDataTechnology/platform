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

# 与 apply-offline-incremental.sh 同一聚合口径：逐文件哈希 → 哈希清单再哈希
H1() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1"; else shasum -a 256 "$1"; fi; }
HS() { if command -v sha256sum >/dev/null 2>&1; then sha256sum; else shasum -a 256; fi; }
package_sha() {
    local dir="$1"
    find "${dir}" -type f \( -name '*.sql' -o -name '*.json' -o -name '*.parquet' \) ! -name manifest.json \
        | sort | while read -r f; do H1 "$f"; done \
        | awk '{print $1}' | HS | awk '{print $1}'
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

# 8b) 同一行有真密钥 + _FILE 引用：旧口径 grep -v 整行丢掉，真密钥被盖绿
printf 'services:\n  db:\n    environment: {POSTGRES_PASSWORD: literalSecret123, OTHER_PASSWORD_FILE: /run/secrets/other}\n' > "${TMP}/bundle/docker-compose.yaml"
bash "${SMOKE}" "${TMP}/bundle" --report-out "${TMP}/r4b.md" >/dev/null 2>&1
grep -q "| SMK-20 | 密钥不硬编码 | FAIL |" "${TMP}/r4b.md"
check "literal secret beside a _FILE reference is FAIL" $?

# 9) 空包（只有 manifest.json，sha 为空输入哈希）不得通过完整性校验
mkdir -p "${TMP}/empty-pkg2"
printf '{"sha256":"%s","version":"1"}\n' "$(printf '' | HS | awk '{print $1}')" > "${TMP}/empty-pkg2/manifest.json"
out="$(bash "${APPLY}" "${TMP}/empty-pkg2" --check-only 2>&1)"; rc=$?
[[ ${rc} -eq 1 ]] && echo "${out}" | grep -q "无数据文件"
check "manifest-only package is rejected as empty" $?

# 10) 含 parquet 的包：--check-only 也必须 BLOCKED(2)，不能报校验通过
mkdir -p "${TMP}/pq-pkg/migrations" "${TMP}/pq-pkg/data"
printf 'SELECT 1;\n' > "${TMP}/pq-pkg/migrations/001.sql"
printf 'PAR1' > "${TMP}/pq-pkg/data/x.parquet"
printf '{"sha256":"%s","version":"2"}\n' "$(package_sha "${TMP}/pq-pkg")" > "${TMP}/pq-pkg/manifest.json"
out="$(bash "${APPLY}" "${TMP}/pq-pkg" --check-only 2>&1)"; rc=$?
[[ ${rc} -eq 2 ]] && echo "${out}" | grep -q "没有 parquet 导入器"
check "parquet package is BLOCKED even under --check-only" $?

# 11) SMK-20 扫 .env：compose 干净但 .env 有明文密钥 → FAIL
mkdir -p "${TMP}/env-bundle"
printf 'services:\n  db:\n    image: postgres@sha256:%s\n' "$(printf 'a%.0s' {1..64})" > "${TMP}/env-bundle/docker-compose.yaml"
printf 'API_KEY=abcdefgh123456\n' > "${TMP}/env-bundle/.env"
bash "${SMOKE}" "${TMP}/env-bundle" --report-out "${TMP}/r5.md" >/dev/null 2>&1
grep -q "| SMK-20 | 密钥不硬编码 | FAIL |" "${TMP}/r5.md"
check "literal secret in .env is FAIL" $?

# 12b) 包内只有 migrations 之外的 sql：完整性过但无迁移可应用时不得记录版本
mkdir -p "${TMP}/misplaced-pkg/sql" "${TMP}/misplaced-pkg/bin"
printf 'SELECT 1;\n' > "${TMP}/misplaced-pkg/sql/001.sql"
printf '{"sha256":"%s","version":"3"}\n' "$(package_sha "${TMP}/misplaced-pkg")" > "${TMP}/misplaced-pkg/manifest.json"
printf '#!/bin/bash\necho "PSQL $*" >> "%s/psql.log"\nexit 0\n' "${TMP}/misplaced-pkg/bin" > "${TMP}/misplaced-pkg/bin/psql"
chmod +x "${TMP}/misplaced-pkg/bin/psql"
out="$(PATH="${TMP}/misplaced-pkg/bin:${PATH}" FD_OPEN_DATA_MCP_DATABASE_URL=postgres://stub bash "${APPLY}" "${TMP}/misplaced-pkg" 2>&1)"; rc=$?
[[ ${rc} -eq 1 ]] && ! grep -q "增量包 3 已应用" <<<"${out}" && ! grep -q -- "-f" "${TMP}/misplaced-pkg/psql.log"
check "package without migrations/*.sql is not recorded as applied" $?

# 13) SMK-09：非空错误页（404 body）不得记 PASS，必须 FAIL
mkdir -p "${TMP}/notfound"
printf 'not found\n' > "${TMP}/notfound/rubric_manage"
out="$(SUP_URL="file://${TMP}/notfound" bash "${SMOKE}" "${TMP}/bundle" --report-out "${TMP}/r6.md" 2>&1)"
grep -q "| SMK-09 | LawBench 私有面工具 | FAIL |" "${TMP}/r6.md"
check "error page body is FAIL (not PASS) for SMK-09" $?

echo "----"
echo "shell_assertions=$((pass + fail)) failed=${fail}"
[[ ${fail} -eq 0 ]]
