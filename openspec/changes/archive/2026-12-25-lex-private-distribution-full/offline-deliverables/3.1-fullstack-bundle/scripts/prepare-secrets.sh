#!/usr/bin/env bash
# 从 bundle .env 生成 compose 需要的 secret 文件（0600），并拒绝占位口令。
#
# 背景：compose 全部走 *_FILE 注入（pg_password/minio_user/minio_password/
# logto_secret/grafana_password），但 install.sh 原来既不建 secrets/ 也不写文件，
# `docker compose up` 会在挂载阶段失败。本脚本把「校验 + 落盘」做成可离线单测的纯步骤。
#
# 用法: prepare-secrets.sh <env-file> <out-dir>
# 退出码: 0=生成完成  1=必填项缺失/仍为占位  2=参数或文件错误
set -uo pipefail

ENV_FILE="${1:-}"
OUT_DIR="${2:-}"

usage() {
    echo "用法: prepare-secrets.sh <env-file> <out-dir>" >&2
}

if [[ -z "${ENV_FILE}" || -z "${OUT_DIR}" ]]; then
    usage
    exit 2
fi
if [[ ! -f "${ENV_FILE}" ]]; then
    echo "[prepare-secrets][FAIL] env 文件不存在: ${ENV_FILE}" >&2
    exit 2
fi

# 取 KEY=VALUE 的最后一次出现（后者覆盖前者），支持 export 前缀与引号包裹。
# 引号内的 `#` 是值的一部分，不是注释：旧口径先去引号再按 `#` 截断，把
# `PG_PASSWORD="quoted pass # phrase"` 写成 `quoted pass `（密码错、exit 0，实测）。
# 现在的顺序：先按引号截取（引号内原样保留），未加引号时才剥离 ` #` 行尾注释。
get_env() {
    local key="$1" raw value
    raw="$(sed -n -E "s/^[[:space:]]*(export[[:space:]]+)?${key}[[:space:]]*=[[:space:]]*//p" "${ENV_FILE}" | tail -n 1)"
    case "${raw}" in
        \"*)
            value="${raw#\"}"
            value="${value%%\"*}"
            ;;
        \'*)
            value="${raw#\'}"
            value="${value%%\'*}"
            ;;
        *)
            value="${raw%%[[:space:]]#*}"
            value="${value%"${value##*[![:space:]]}"}"
            ;;
    esac
    printf '%s\n' "${value}"
}

random_hex() {
    if command -v openssl >/dev/null 2>&1; then
        openssl rand -hex 16
    elif command -v od >/dev/null 2>&1; then
        dd if=/dev/urandom bs=32 count=1 2>/dev/null | od -An -tx1 | tr -d ' \n'
    else
        # 两个生成器都没有时旧口径静默写出 0 字节 logto_secret.txt 并 exit 0
        # （实测）：compose 会把空口令挂进容器，而安装报告说「5 个 secret 已写入」。
        return 1
    fi
}

# 占位判定要剥两端空白：旧口径只去尾部空白，`PG_PASSWORD=" changeme"`（引号内前导
# 空格）绕开占位检查被判真口令、写进 secret 文件 exit 0（实测，round 30）。实际落盘的
# 值不裁剪（引号内空格仍是密码的一部分），只有占位判断用 trim 后的副本。
trim_ws() {
    local t="$1"
    t="${t#"${t%%[![:space:]]*}"}"
    t="${t%"${t##*[![:space:]]}"}"
    printf '%s' "${t}"
}

REQUIRED="PG_PASSWORD MINIO_USER MINIO_PASSWORD GRAFANA_PASSWORD"
bad=""
for key in ${REQUIRED}; do
    value="$(get_env "${key}")"
    trimmed="$(trim_ws "${value}")"
    case "${trimmed}" in
        "" | changeme) bad="${bad} ${key}" ;;
    esac
done
if [[ -n "${bad}" ]]; then
    echo "[prepare-secrets][FAIL] 以下必填项缺失或仍为占位(changeme):${bad}" >&2
    echo "[prepare-secrets] 先把 env.install.template 复制为 .env 并填真实值，再重跑安装。" >&2
    exit 1
fi

LOGTO_SECRET="$(get_env LOGTO_APP_SECRET)"
LOGTO_TRIMMED="$(trim_ws "${LOGTO_SECRET}")"
case "${LOGTO_TRIMMED}" in
    "" | changeme)
        # 生成失败（无 openssl 且无 od）必须具名 BLOCKED_ENV(2)，不能写空 secret 后 exit 0。
        if ! LOGTO_SECRET="$(random_hex)"; then
            echo "[prepare-secrets][BLOCKED_ENV] 缺 openssl 与 od，无法生成 logto_secret。" >&2
            echo "[prepare-secrets] 解除条件: 安装 openssl（或 coreutils 的 od），或在 .env 显式给 LOGTO_APP_SECRET。" >&2
            exit 2
        fi
        if [[ ! "${LOGTO_SECRET}" =~ ^[0-9a-f]{32}$ ]]; then
            echo "[prepare-secrets][BLOCKED_ENV] 生成的 logto_secret 不是 32 位 hex（得到 '${LOGTO_SECRET}'），拒绝落盘。" >&2
            exit 2
        fi
        ;;
esac

umask 077
mkdir -p "${OUT_DIR}" || { echo "[prepare-secrets][FAIL] 无法创建 ${OUT_DIR}" >&2; exit 2; }
chmod 700 "${OUT_DIR}" 2>/dev/null || true

write_secret() { # $1=文件名(不含 .txt) $2=值
    printf '%s' "$2" > "${OUT_DIR}/$1.txt" || {
        echo "[prepare-secrets][FAIL] 写入 $1.txt 失败" >&2
        return 1
    }
    chmod 600 "${OUT_DIR}/$1.txt" || return 1
}

write_secret pg_password "$(get_env PG_PASSWORD)" || exit 2
write_secret minio_user "$(get_env MINIO_USER)" || exit 2
write_secret minio_password "$(get_env MINIO_PASSWORD)" || exit 2
write_secret grafana_password "$(get_env GRAFANA_PASSWORD)" || exit 2
write_secret logto_secret "${LOGTO_SECRET}" || exit 2

echo "[prepare-secrets] OK: 5 个 secret 写入 ${OUT_DIR}（目录 0700 / 文件 0600）"
exit 0
