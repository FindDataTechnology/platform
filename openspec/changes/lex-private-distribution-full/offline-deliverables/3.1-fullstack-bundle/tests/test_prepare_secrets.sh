#!/usr/bin/env bash
# 3.1 secret 落盘回归：必填校验、0600/0700、引号值、logto 自动生成、参数错误。
# 跑法: bash offline-deliverables/3.1-fullstack-bundle/tests/test_prepare_secrets.sh
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BUNDLE_DIR="$(cd "${HERE}/.." && pwd)"
SCRIPT="${BUNDLE_DIR}/scripts/prepare-secrets.sh"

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

cat > "${TMP}/good.env" <<'EOF'
PG_PASSWORD=s3cret-pg
MINIO_USER=lex-minio
MINIO_PASSWORD=minio-pass-1
GRAFANA_PASSWORD=graf-pass
LOGTO_APP_SECRET=logto-fixed-secret
EOF

# 1) happy path：5 个文件、0600、内容正确、logto 用给定值
out="$(bash "${SCRIPT}" "${TMP}/good.env" "${TMP}/secrets" 2>&1)"; rc=$?
[[ ${rc} -eq 0 ]] && echo "${out}" | grep -q "5 个 secret"
check "valid env writes 5 secrets (exit 0)" $?

count="$(find "${TMP}/secrets" -name '*.txt' -perm 600 2>/dev/null | wc -l | tr -d ' ')"
[[ "${count}" = "5" ]]
check "all secret files are mode 0600" $?

[[ "$(cat "${TMP}/secrets/pg_password.txt")" = "s3cret-pg" && \
   "$(cat "${TMP}/secrets/logto_secret.txt")" = "logto-fixed-secret" ]]
check "secret contents match env values" $?

dirmode="$(ls -ld "${TMP}/secrets" | cut -c1-10)"
[[ "${dirmode}" = "drwx------" ]]
check "secret directory is 0700" $?

# 2) 缺必填 → exit 1 且指名，不落任何文件
grep -v '^PG_PASSWORD=' "${TMP}/good.env" > "${TMP}/missing.env"
out="$(bash "${SCRIPT}" "${TMP}/missing.env" "${TMP}/sec2" 2>&1)"; rc=$?
[[ ${rc} -eq 1 ]] && echo "${out}" | grep -q "PG_PASSWORD" && [[ ! -e "${TMP}/sec2/pg_password.txt" ]]
check "missing required key fails with exit 1 and names it" $?

# 3) changeme 占位 → exit 1
sed 's/^PG_PASSWORD=.*/PG_PASSWORD=changeme/' "${TMP}/good.env" > "${TMP}/placeholder.env"
out="$(bash "${SCRIPT}" "${TMP}/placeholder.env" "${TMP}/sec3" 2>&1)"; rc=$?
[[ ${rc} -eq 1 ]] && echo "${out}" | grep -q "PG_PASSWORD"
check "changeme placeholder is rejected" $?

# 4) 引号包裹的值去掉引号、保留空格
cat > "${TMP}/quoted.env" <<'EOF'
export PG_PASSWORD="quoted pass phrase"
MINIO_USER='quoted-user'
MINIO_PASSWORD=minio-pass-2
GRAFANA_PASSWORD=graf-pass-2
EOF
bash "${SCRIPT}" "${TMP}/quoted.env" "${TMP}/sec4" >/dev/null 2>&1
[[ "$(cat "${TMP}/sec4/pg_password.txt")" = "quoted pass phrase" && \
   "$(cat "${TMP}/sec4/minio_user.txt")" = "quoted-user" ]]
check "quoted values are unwrapped and preserved" $?

# 5) 缺 LOGTO_APP_SECRET → 自动生成 32 位 hex
grep -v '^LOGTO_APP_SECRET=' "${TMP}/good.env" > "${TMP}/nologto.env"
bash "${SCRIPT}" "${TMP}/nologto.env" "${TMP}/sec5" >/dev/null 2>&1
generated="$(cat "${TMP}/sec5/logto_secret.txt")"
[[ ${#generated} -eq 32 ]] && echo "${generated}" | grep -qE '^[0-9a-f]{32}$'
check "absent logto secret is generated as 32 hex chars" $?

# 6) 无参数 → exit 2；env 文件不存在 → exit 2
bash "${SCRIPT}" >/dev/null 2>&1; rc1=$?
bash "${SCRIPT}" "${TMP}/nope.env" "${TMP}/sec6" >/dev/null 2>&1; rc2=$?
[[ ${rc1} -eq 2 && ${rc2} -eq 2 ]]
check "usage and missing env file exit 2" $?

echo "----"
echo "shell_assertions=$((pass + fail)) failed=${fail}"
[[ ${fail} -eq 0 ]]
