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
# 去掉值两侧空白：`PG_PASSWORD=changeme `（尾随空格）旧口径原样留下，占位值绕过
# `case changeme` 检查被写成真密码（实测）。
get_env() {
    local key="$1"
    sed -n -E "s/^[[:space:]]*(export[[:space:]]+)?${key}[[:space:]]*=[[:space:]]*//p" "${ENV_FILE}" \
        | tail -n 1 \
        | sed -E 's/^"(.*)"$/\1/; s/^'"'"'(.*)'"'"'$/\1/; s/[[:space:]]+$//; s/[[:space:]]+#.*$//'
}

random_hex() {
    if command -v openssl >/dev/null 2>&1; then
        openssl rand -hex 16
    else
        dd if=/dev/urandom bs=32 count=1 2>/dev/null | od -An -tx1 | tr -d ' \n'
    fi
}

REQUIRED="PG_PASSWORD MINIO_USER MINIO_PASSWORD GRAFANA_PASSWORD"
bad=""
for key in ${REQUIRED}; do
    value="$(get_env "${key}")"
    case "${value}" in
        "" | changeme) bad="${bad} ${key}" ;;
    esac
done
if [[ -n "${bad}" ]]; then
    echo "[prepare-secrets][FAIL] 以下必填项缺失或仍为占位(changeme):${bad}" >&2
    echo "[prepare-secrets] 先把 .env.bundle.template 复制为 .env 并填真实值，再重跑安装。" >&2
    exit 1
fi

LOGTO_SECRET="$(get_env LOGTO_APP_SECRET)"
case "${LOGTO_SECRET}" in
    "" | changeme) LOGTO_SECRET="$(random_hex)" ;;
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
