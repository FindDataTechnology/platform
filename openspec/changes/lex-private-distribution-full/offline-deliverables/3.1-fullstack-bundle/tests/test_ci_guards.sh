#!/usr/bin/env bash
# 3.1 CI 守卫回归：明文密钥扫描逐条红绿对照（审核 must-fix：同行 _FILE 豁免掩盖真密钥）。
# 跑法: bash offline-deliverables/3.1-fullstack-bundle/tests/test_ci_guards.sh
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BUNDLE_DIR="$(cd "${HERE}/.." && pwd)"
SCRIPT="${BUNDLE_DIR}/scripts/ci-guards.sh"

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

# 探针骨架：registry.local 镜像(非云端清单成员) + 三个必需 secret 已定义，
# 使 guard 的 1-4 节不误报，只留第 5 节明文密钥扫描作为真判点。
probe() { # $1 文件名  $2 environment 行内容
    cat > "${TMP}/${1}" <<EOF
services:
  db:
    image: registry.local/fd-lex/db@sha256:0a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f9
    environment:
      ${2}
secrets:
  pg_password: {file: ./x}
  minio_user: {file: ./x}
  minio_password: {file: ./x}
EOF
}

expect_red() { # $1 描述 $2 文件名：guard 应 exit 1 且命中明文密钥
    out="$(bash "${SCRIPT}" "${TMP}/${2}" 2>&1)"; rc=$?
    if [[ ${rc} -eq 1 ]] && grep -q '明文密钥' <<<"${out}"; then
        check "$1" 0
    else
        check "$1" 1
    fi
}

expect_green() { # $1 描述 $2 文件名：guard 应 exit 0 且无明文密钥
    out="$(bash "${SCRIPT}" "${TMP}/${2}" 2>&1)"; rc=$?
    if [[ ${rc} -eq 0 ]] && ! grep -q '明文密钥' <<<"${out}"; then
        check "$1" 0
    else
        check "$1" 1
    fi
}

# 1. 干净模板应 PASS（占位镜像只 WARN）
out="$(bash "${SCRIPT}" "${BUNDLE_DIR}/docker-compose.lex-full.yaml.template" 2>&1)"; rc=$?
if [[ ${rc} -eq 0 ]] && ! grep -q '明文密钥' <<<"${out}"; then
    check "clean template passes guard" 0
else
    check "clean template passes guard" 1
fi

# 2. 干净样本应 PASS
out="$(bash "${SCRIPT}" "${BUNDLE_DIR}/sample/docker-compose.clean.yaml" 2>&1)"; rc=$?
if [[ ${rc} -eq 0 ]] && ! grep -q '明文密钥' <<<"${out}"; then
    check "clean sample passes guard" 0
else
    check "clean sample passes guard" 1
fi

# 3. 同行既有明文密钥又有 _FILE 引用：必须 FAIL（must-fix 回归；旧口径整行豁免盖绿）
probe "same-line.yaml" 'POSTGRES_PASSWORD: literalSecret123, OTHER_PASSWORD_FILE: /run/secrets/other'
expect_red "same-line literal secret + _FILE ref reds" "same-line.yaml"

# 4. 单独明文密钥也应 FAIL
probe "plain.yaml" 'POSTGRES_PASSWORD: anotherSecret456'
expect_red "plain literal secret reds" "plain.yaml"

# 5. 只 _FILE 引用应 PASS（引证不得误杀）
probe "only-file.yaml" 'POSTGRES_PASSWORD_FILE: /run/secrets/pg'
expect_green "_FILE ref alone passes" "only-file.yaml"

# 6. 模板占位（${VAR}/{{VAR}}）应 PASS——片段口径不误报占位值
probe "placeholder.yaml" 'POSTGRES_PASSWORD: "\${PG_PASSWORD}", MINIO_ROOT_PASSWORD: "{{MINIO_ROOT_PASSWORD}}"'
expect_green "template placeholders pass" "placeholder.yaml"

# 7. 含空格口令（round-8 回归）应 FAIL
probe "spacey.yaml" 'POSTGRES_PASSWORD: "my secret pass 2026"'
expect_red "space-containing password reds" "spacey.yaml"

echo "----"
echo "shell_assertions=$((pass + fail)) failed=${fail}"
[[ ${fail} -eq 0 ]]