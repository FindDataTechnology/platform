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

# 10b) 嵌套子目录里的 parquet（data/part-1/x.parquet）：旧口径 compgen 只扫 data/*.parquet
#      与根 *.parquet，嵌套文件被聚合哈希计入却绕过 BLOCKED 检查（实测 --check-only exit 0）。
mkdir -p "${TMP}/nested-pq-pkg/migrations" "${TMP}/nested-pq-pkg/data/part-1"
printf 'SELECT 1;\n' > "${TMP}/nested-pq-pkg/migrations/001.sql"
printf 'PAR1' > "${TMP}/nested-pq-pkg/data/part-1/x.parquet"
printf '{"sha256":"%s","version":"2b"}\n' "$(package_sha "${TMP}/nested-pq-pkg")" > "${TMP}/nested-pq-pkg/manifest.json"
out="$(bash "${APPLY}" "${TMP}/nested-pq-pkg" --check-only 2>&1)"; rc=$?
[[ ${rc} -eq 2 ]] && echo "${out}" | grep -q "没有 parquet 导入器"
check "nested parquet package is BLOCKED even under --check-only" $?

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
# 13) SMK-09：非空错误页（404 body）不得记 PASS，必须 FAIL
#     curl 对 file:// 的「文件不存在」也返回 000 + 空 body，那测到的是「不可达」；
#     要测「可达但响应不是 2xx JSON object」，必须让错误页文件真的存在。
#     冒烟器请求 ${SUP_URL}/tools/<tool>，故夹具落在 tools/ 子目录。
mkdir -p "${TMP}/notfound/tools"
printf 'not found\n' > "${TMP}/notfound/tools/rubric_manage"
out="$(SUP_URL="file://${TMP}/notfound" bash "${SMOKE}" "${TMP}/bundle" --report-out "${TMP}/r6.md" 2>&1)"
grep -q "| SMK-09 | LawBench 私有面工具 | FAIL |" "${TMP}/r6.md"
check "error page body is FAIL (not PASS) for SMK-09" $?

# 14) 冒烟脚本退出码：设计文档写明「有失败返回 1」，旧口径恒 exit 0（实测 4 条 FAIL 仍 0），
#     整机冒烟的判据在 CI 里永远无法判红。
printf 'services:\n  db:\n    environment:\n      POSTGRES_PASSWORD: supersecret123\n' > "${TMP}/bundle/docker-compose.yaml"
bash "${SMOKE}" "${TMP}/bundle" --report-out "${TMP}/r7.md" >/dev/null 2>&1; rc=$?
[[ ${rc} -eq 1 ]]
check "smoke exits 1 when the report has FAIL rows" $?

# 15) 只有 BLOCKED（无 FAIL）时退出 2：BLOCKED 不是通过，也不是产品失败。
#     报告内容由本机网络决定（外网可达时 SMK-19 必 FAIL、file:// 端点会记 FAIL），
#     故把三个探测端点与离线探针都指向不可达的本地端口，稳定拿到纯 BLOCKED 报告。
#     需要 12 个 @sha256 才不触发 SMK-21 FAIL。
mkdir -p "${TMP}/blocked-bundle"
{
    echo 'services:'
    for i in $(seq 1 12); do
        printf '  s%d:\n    image: registry.local/x@sha256:%s\n' "${i}" "$(printf 'a%.0s' {1..64})"
    done
} > "${TMP}/blocked-bundle/docker-compose.yaml"
printf 'PASSWORD_FILE=x\n' > "${TMP}/blocked-bundle/.env"
MCP_URL=http://127.0.0.1:1 API_URL=http://127.0.0.1:1 SUP_URL=http://127.0.0.1:1 \
    OFFLINE_PROBE_URL=http://127.0.0.1:1 \
    bash "${SMOKE}" "${TMP}/blocked-bundle" --report-out "${TMP}/r8.md" >/dev/null 2>&1; rc=$?
[[ ${rc} -eq 2 ]] && ! grep -q '| FAIL |' "${TMP}/r8.md" && grep -q '| BLOCKED |' "${TMP}/r8.md"
check "smoke exits 2 on BLOCKED-only report" $?

# 16) 报告里既有 FAIL 又有 BLOCKED：FAIL 优先（exit 1）
printf 'API_KEY=abcdefgh123456\n' > "${TMP}/bundle/.env"
printf 'services:\n  db:\n    environment:\n      POSTGRES_PASSWORD: supersecret123\n' > "${TMP}/bundle/docker-compose.yaml"
bash "${SMOKE}" "${TMP}/bundle" --report-out "${TMP}/r9.md" >/dev/null 2>&1; rc=$?
[[ ${rc} -eq 1 ]] && grep -q '| FAIL |' "${TMP}/r9.md" && grep -q '| BLOCKED |' "${TMP}/r9.md"
check "FAIL outranks BLOCKED in smoke exit code" $?

# 17) 最小 PATH（无 awk）下冒烟汇总不得静默退化：旧口径六处 `awk -F'|'` 在缺 awk 时
#     全部返回空串，四个计数分支全不命中，报告写 `core= chan= infra= sec=` 且
#     `FAIL= BLOCKED=`（空串）→ 判定落 exit 0；BLOCKED/FAIL 被当成全绿（实测）。
#     新口径：纯 bash 计数；计数拿不到即 BLOCKED_ENV exit 2，绝不 exit 0。
NOAWK_DIR="${TMP}/noawk-bin"
mkdir -p "${NOAWK_DIR}"
for tool in bash cat curl date dirname grep head jq mkdir sed tr printf find sort wc \
            sha256sum shasum cmp cut env mktemp rm ls; do
    p="$(command -v "${tool}" 2>/dev/null)" && ln -sf "${p}" "${NOAWK_DIR}/${tool}"
done
PATH="${NOAWK_DIR}" MCP_URL=http://127.0.0.1:1 API_URL=http://127.0.0.1:1 \
    SUP_URL=http://127.0.0.1:1 OFFLINE_PROBE_URL=http://127.0.0.1:1 \
    bash "${SMOKE}" --report-out "${TMP}/r10.md" >"${TMP}/r10.log" 2>&1; rc=$?
# 计数必须是真数字：旧口径这里打 `FAIL= BLOCKED=`（空串）并 exit 0。
[[ ${rc} -eq 2 ]] \
    && grep -qE '\[DONE\] 判定: PASS=[0-9]+ FAIL=[0-9]+ BLOCKED=[0-9]+' "${TMP}/r10.log" \
    && grep -qE '核心功能: [0-9]+/9' "${TMP}/r10.md"
check "smoke without awk still emits numeric counts (never a silent green)" $?

# 18) 报告写不出（--report-out 是目录）不得照打「报告: …」成功行当没事：
#     旧口径 `{...} > "${REPORT_OUT}"` 失败只打一行 bash IO 错误，仍打印
#     `[DONE] 报告: …` 与判定，退出码来自报告内容而非写入结果（实测：写不出仍走到 exit 2）。
#     新口径：写不出即 BLOCKED_ENV exit 2 + 具名「报告写入失败」，不冒充判定已完成。
mkdir -p "${TMP}/report-is-dir"
MCP_URL=http://127.0.0.1:1 API_URL=http://127.0.0.1:1 SUP_URL=http://127.0.0.1:1 \
    OFFLINE_PROBE_URL=http://127.0.0.1:1 \
    bash "${SMOKE}" --report-out "${TMP}/report-is-dir" >"${TMP}/r11.log" 2>&1; rc=$?
[[ ${rc} -eq 2 ]] && grep -q "报告写入失败" "${TMP}/r11.log" \
    && ! grep -q '\[DONE\] 判定' "${TMP}/r11.log"
check "unwritable report path is named BLOCKED_ENV, not a fake verdict" $?

# 19) 缺 awk 不得改变判定：旧口径聚合哈希的 `awk '{print $1}'` 在缺 awk 时返回空串，
#     **好包**被判「无法计算文件哈希(哈希工具缺失)」exit 1——而 exit 1 在本脚本是
#     「完整性校验失败」，冒烟器 SMK-12 拿到 exit 1 就记「坏包拒绝 PASS」：对好包也成立，
#     该判据在缺工具环境不可能红。新口径去掉 awk 依赖：好包仍 exit 0、坏包仍 exit 1，
#     判定与 awk 在不在无关。
PATH="${NOAWK_DIR}" bash "${APPLY}" "${PKG_VALID}" --check-only >/dev/null 2>&1; rc=$?
[[ ${rc} -eq 0 ]]
check "good package is still accepted without awk (exit 0)" $?

# 20) 同一最小 PATH 下坏包仍必须被拒 exit 1（不是 exit 0 放过、也不是 2 冒充拒绝）。
PATH="${NOAWK_DIR}" bash "${APPLY}" "${PKG_BAD}" --check-only >/dev/null 2>&1; rc=$?
[[ ${rc} -eq 1 ]]
check "bad package is still rejected without awk (exit 1)" $?

# 21) 真的没有哈希工具（sha256sum/shasum 都不在）时，好包不得判成「篡改」：
#     旧口径打「无法计算文件哈希」exit 1 → SMK-12 记「坏包拒绝 PASS」（假绿）。
#     新口径：具名 BLOCKED_ENV exit 2，与缺 jq/psql 同口径。
NOHASH_DIR="${TMP}/nohash-bin"
mkdir -p "${NOHASH_DIR}"
for tool in bash cat curl date dirname grep head jq mkdir sed tr printf find sort wc \
            cmp cut env mktemp rm ls; do
    p="$(command -v "${tool}" 2>/dev/null)" && ln -sf "${p}" "${NOHASH_DIR}/${tool}"
done
out="$(PATH="${NOHASH_DIR}" bash "${APPLY}" "${PKG_VALID}" --check-only 2>&1)"; rc=$?
[[ ${rc} -eq 2 ]] && grep -q "BLOCKED_ENV" <<<"${out}" && ! grep -q "完整性校验失败" <<<"${out}"
check "missing hash tools is BLOCKED_ENV, not tampering" $?

# 21b) SMK-20 非 ASCII 首字符的明文口令：旧口径只认 8 个以上 ASCII 字符，
#      `POSTGRES_PASSWORD: 你好Pass123` 判「无明文密钥」PASS（实测）。必须 FAIL。
printf 'services:\n  db:\n    environment:\n      POSTGRES_PASSWORD: 你好Pass123\n' > "${TMP}/bundle/docker-compose.yaml"
bash "${SMOKE}" "${TMP}/bundle" --report-out "${TMP}/r12.md" >/dev/null 2>&1
grep -q "| SMK-20 | 密钥不硬编码 | FAIL |" "${TMP}/r12.md"
check "non-ASCII literal secret is FAIL" $?

# 21c) ${VAR} / {{VAR}} 模板占位仍必须 PASS（收紧正则不得误杀）
#      用干净目录：前面的用例在 ${TMP}/bundle/.env 留过明文密钥，会污染 SMK-20。
mkdir -p "${TMP}/placeholder-bundle"
printf 'services:\n  db:\n    environment:\n      POSTGRES_PASSWORD: ${PG_PASSWORD}\n' > "${TMP}/placeholder-bundle/docker-compose.yaml"
bash "${SMOKE}" "${TMP}/placeholder-bundle" --report-out "${TMP}/r13.md" >/dev/null 2>&1
grep -q "| SMK-20 | 密钥不硬编码 | PASS |" "${TMP}/r13.md"
check "template placeholder does not trip SMK-20" $?

# 21d) 小写键名的明文口令：design §安全与隔离 SMK-20 的 grep 是 `(password|secret|key)`，
#      旧口径只认大写，`password: hunter2` 判「无明文密钥」PASS（实测）。
mkdir -p "${TMP}/lowercase-bundle"
printf 'services:\n  db:\n    environment:\n      password: hunter2\n' > "${TMP}/lowercase-bundle/docker-compose.yaml"
bash "${SMOKE}" "${TMP}/lowercase-bundle" --report-out "${TMP}/r14.md" >/dev/null 2>&1
grep -q "| SMK-20 | 密钥不硬编码 | FAIL |" "${TMP}/r14.md"
check "lowercase literal secret is FAIL" $?

# 21e) SMK-21 只数 `@sha256:` 出现次数：12 个 `@sha256:zzz` 旧口径判「12 个 digest PASS」
#      （实测，exit 1 来自 SMK-19 外网 FAIL，不是 digest 判据）。合法 digest 才计数。
mkdir -p "${TMP}/bad-digest-bundle"
{
    echo 'services:'
    for i in $(seq 1 12); do
        printf '  s%d:\n    image: registry.local/x@sha256:zzz\n' "${i}"
    done
} > "${TMP}/bad-digest-bundle/docker-compose.yaml"
bash "${SMOKE}" "${TMP}/bad-digest-bundle" --report-out "${TMP}/r15.md" >/dev/null 2>&1
grep -q "| SMK-21 | 镜像 digest 锁定 | FAIL |" "${TMP}/r15.md"
check "malformed digests are FAIL, not counted as locked" $?

# 21f) 10 个已锁 + 1 个浮动 tag：旧口径只数合法 digest 个数，判 `PASS | 10 个 digest`
#      （实测），那条 `:latest` 从未被看。inventory 口径要求每条 image: 行都锁。
mkdir -p "${TMP}/float-bundle"
{
    echo 'services:'
    for i in $(seq 1 10); do
        printf '  s%d:\n    image: registry.local/x@sha256:%s\n' "${i}" "$(printf 'a%.0s' {1..64})"
    done
    printf '  float:\n    image: registry.local/x:latest\n'
} > "${TMP}/float-bundle/docker-compose.yaml"
bash "${SMOKE}" "${TMP}/float-bundle" --report-out "${TMP}/r16.md" >/dev/null 2>&1
grep -q "| SMK-21 | 镜像 digest 锁定 | FAIL |" "${TMP}/r16.md"
check "a floating tag beside ten locked images is FAIL" $?

# 21g) 注释里的示例 digest 不算「已锁镜像」：旧口径 `grep -oE '@sha256:64hex' 全文`
#      把注释里 12 个 digest 数进 N_DIGEST，`services: {}` 的空 compose 判
#      `PASS | 12 个 digest`（实测）。digest 判据必须落在 image: 行上。
mkdir -p "${TMP}/comment-digest-bundle"
{
    echo '# 示例（不是镜像）: registry.local/x@sha256:'"$(printf 'a%.0s' {1..64})"
    for i in $(seq 1 11); do
        echo "# ref ${i}: registry.local/y@sha256:$(printf 'b%.0s' {1..64})"
    done
    echo 'services: {}'
} > "${TMP}/comment-digest-bundle/docker-compose.yaml"
MCP_URL=http://127.0.0.1:1 API_URL=http://127.0.0.1:1 SUP_URL=http://127.0.0.1:1 \
    OFFLINE_PROBE_URL=http://127.0.0.1:1 \
    bash "${SMOKE}" "${TMP}/comment-digest-bundle" --report-out "${TMP}/r17.md" >/dev/null 2>&1
grep -q "| SMK-21 | 镜像 digest 锁定 | FAIL |" "${TMP}/r17.md"
check "digests only in comments do not count as locked images" $?

# 22) `SECRET_KEY` / `PRIVATE_KEY` / `apikey` 字面量：design SMK-20 的键名语义是
#     `(password|secret|key)`，旧口径只认 PASSWORD/SECRET/API_KEY/TOKEN，
#     这三类全判 PASS（实测）。
for probe_key in 'SECRET_KEY: abc12345' 'PRIVATE_KEY: abc12345' 'apikey: abc12345'; do
    mkdir -p "${TMP}/key-bundle"
    printf 'services:\n  db:\n    image: postgres@sha256:%s\n    environment:\n      %s\n' \
        "$(printf 'a%.0s' {1..64})" "${probe_key}" > "${TMP}/key-bundle/docker-compose.yaml"
    MCP_URL=http://127.0.0.1:1 API_URL=http://127.0.0.1:1 SUP_URL=http://127.0.0.1:1 \
        OFFLINE_PROBE_URL=http://127.0.0.1:1 \
        bash "${SMOKE}" "${TMP}/key-bundle" --report-out "${TMP}/rk.md" >/dev/null 2>&1
    grep -q "| SMK-20 | 密钥不硬编码 | FAIL |" "${TMP}/rk.md"
    check "SMK-20 catches literal '${probe_key%%:*}'" $?
done

# 23) flow 风格 compose：`flow: {image: nginx:latest}` 的 image 不在行首，旧口径
#     SMK-21 的 inventory 只读 `^\s*image:` 行 → 11 个已锁 + 1 个 flow `:latest`
#     判 `PASS | 11 个 digest`（实测）。flow 镜像必须进 inventory 并被判未锁。
mkdir -p "${TMP}/flow-bundle"
{
    echo 'services:'
    for i in $(seq 1 11); do
        printf '  s%d:\n    image: registry.local/x@sha256:%s\n' "${i}" "$(printf 'a%.0s' {1..64})"
    done
    printf '  flow: {image: nginx:latest}\n'
} > "${TMP}/flow-bundle/docker-compose.yaml"
MCP_URL=http://127.0.0.1:1 API_URL=http://127.0.0.1:1 SUP_URL=http://127.0.0.1:1 \
    OFFLINE_PROBE_URL=http://127.0.0.1:1 \
    bash "${SMOKE}" "${TMP}/flow-bundle" --report-out "${TMP}/rf.md" >/dev/null 2>&1
grep -q "| SMK-21 | 镜像 digest 锁定 | FAIL |" "${TMP}/rf.md" \
    && grep -q 'nginx:latest' "${TMP}/rf.md"
check "SMK-21 inventories flow-style images" $?

# 24) 单镜像 compose：旧口径固定要求 `N_DIGEST >= 10`，1 个合法 digest 也判
#     `FAIL | digest 数量 1 < 10`（实测）——判据在真实小拓扑上触发错方向。
#     验收判据是「每条镜像都锁」，不是数量下限。
mkdir -p "${TMP}/single-bundle"
printf 'services:\n  db:\n    image: postgres@sha256:%s\n' "$(printf 'a%.0s' {1..64})" \
    > "${TMP}/single-bundle/docker-compose.yaml"
MCP_URL=http://127.0.0.1:1 API_URL=http://127.0.0.1:1 SUP_URL=http://127.0.0.1:1 \
    OFFLINE_PROBE_URL=http://127.0.0.1:1 \
    bash "${SMOKE}" "${TMP}/single-bundle" --report-out "${TMP}/rs.md" >/dev/null 2>&1
grep -q "| SMK-21 | 镜像 digest 锁定 | PASS |" "${TMP}/rs.md"
check "SMK-21 accepts a single fully-locked image" $?

# 25. 模板占位的 `{{...}}` 不能因 flow 展开被拆散：12 条占位镜像一条不剩时，
#     旧口径 `N_DIGEST=0` 打 FAIL（方向上是红的，但同一套坏展开对「已锁模板」
#     会丢失整条 image，判 PASS）。这里钉「占位仍在清单里被看到」：12 条未锁。
mkdir -p "${TMP}/tmpl-bundle"
cp "${SMOKE_DIR}/../3.1-fullstack-bundle/docker-compose.lex-full.yaml.template" \
    "${TMP}/tmpl-bundle/docker-compose.yaml"
MCP_URL=http://127.0.0.1:1 API_URL=http://127.0.0.1:1 SUP_URL=http://127.0.0.1:1 \
    OFFLINE_PROBE_URL=http://127.0.0.1:1 \
    bash "${SMOKE}" "${TMP}/tmpl-bundle" --report-out "${TMP}/rt.md" >/dev/null 2>&1
grep -q "| SMK-21 | 镜像 digest 锁定 | FAIL |" "${TMP}/rt.md" \
    && grep -q '{{POSTGRES_IMAGE}}' "${TMP}/rt.md"
check "SMK-21 keeps template placeholders in the image inventory" $?

# 26) YAML 键名带引号或空格：`"image": "...:latest"` / `image : "...:latest"` 是合法
#     YAML，旧口径只认紧贴的裸 `image:`，两条未锁镜像都抽不到，SMK-21 打
#     `PASS | 1 个镜像均锁 digest`（实测）。inventory 必须认这两种写法。
mkdir -p "${TMP}/quoted-image-bundle"
cat > "${TMP}/quoted-image-bundle/docker-compose.yaml" <<'YAML'
services:
  a:
    image: "ccr.ccs.tencentyun.com/fd-lex/a@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  b:
    "image": "evil.example.com/acme/quoted:latest"
  c:
    image : "evil.example.com/acme/spaced:latest"
YAML
MCP_URL=http://127.0.0.1:1 API_URL=http://127.0.0.1:1 SUP_URL=http://127.0.0.1:1 \
    OFFLINE_PROBE_URL=http://127.0.0.1:1 \
    bash "${SMOKE}" "${TMP}/quoted-image-bundle" --report-out "${TMP}/rq.md" >/dev/null 2>&1
grep -q "| SMK-21 | 镜像 digest 锁定 | FAIL |" "${TMP}/rq.md" \
    && grep -q 'evil.example.com/acme/quoted:latest' "${TMP}/rq.md" \
    && grep -q 'evil.example.com/acme/spaced:latest' "${TMP}/rq.md"
check "SMK-21 inventories quoted/space image keys" $?

# 27) 冒号后带空格的引号键名口令：`"POSTGRES_PASSWORD": "hunter2"` 是合法 YAML，
#     旧口径键名首字符必须是字母、冒号必须紧跟，整条漏判 SMK-20 打 PASS（实测）。
#     守卫侧（3.1）早已认这种写法，冒烟器口径必须对齐。
mkdir -p "${TMP}/quoted-secret-bundle"
printf 'services:\n  db:\n    image: postgres@sha256:%s\n    environment:\n      "POSTGRES_PASSWORD": "hunter2"\n' \
    "$(printf 'a%.0s' {1..64})" > "${TMP}/quoted-secret-bundle/docker-compose.yaml"
MCP_URL=http://127.0.0.1:1 API_URL=http://127.0.0.1:1 SUP_URL=http://127.0.0.1:1 \
    OFFLINE_PROBE_URL=http://127.0.0.1:1 \
    bash "${SMOKE}" "${TMP}/quoted-secret-bundle" --report-out "${TMP}/rqs.md" >/dev/null 2>&1
grep -q "| SMK-20 | 密钥不硬编码 | FAIL |" "${TMP}/rqs.md"
check "SMK-20 catches a quoted literal secret key" $?

# 28) 一条 image 都没抽到的 compose（`services: {}`）：旧口径 UNLOCKED_IMAGES 把 printf
#     的空行当成一条「未锁镜像」，报告写成 `未锁 digest 的镜像:  `（空清单），
#     永远走不到专判「未从 compose 抽到任何 image」的空 inventory 分支（实测）。
mkdir -p "${TMP}/no-image-bundle"
printf 'services: {}\n' > "${TMP}/no-image-bundle/docker-compose.yaml"
MCP_URL=http://127.0.0.1:1 API_URL=http://127.0.0.1:1 SUP_URL=http://127.0.0.1:1 \
    OFFLINE_PROBE_URL=http://127.0.0.1:1 \
    bash "${SMOKE}" "${TMP}/no-image-bundle" --report-out "${TMP}/rni.md" >/dev/null 2>&1
grep -q "| SMK-21 | 镜像 digest 锁定 | FAIL | 未从 compose 抽到任何 image" "${TMP}/rni.md"
check "SMK-21 names an empty image inventory instead of blaming unlocked images" $?

# 29) 选项缺值：旧口径 `${2:-}` 后直接 `shift 2`，只剩一个参数时 shift 失败原地死循环
#     （`timeout 2 ... --report-out` rc=124，实测，round 30）。缺值应立刻按用法错误 exit 2，
#     不得卡住也不得写报告。
out="$(bash "${SMOKE}" --report-out 2>&1)"; rc1=$?
out2="$(bash "${SMOKE}" "${TMP}/bundle" --bad-package 2>&1)"; rc2=$?
[[ ${rc1} -eq 2 && ${rc2} -eq 2 ]] \
    && grep -q 'Missing value for --report-out' <<<"${out}" \
    && grep -q 'Missing value for --bad-package' <<<"${out2}"
check "missing option values exit 2 as usage errors instead of hanging" $?

echo "----"
echo "shell_assertions=$((pass + fail)) failed=${fail}"
[[ ${fail} -eq 0 ]]
