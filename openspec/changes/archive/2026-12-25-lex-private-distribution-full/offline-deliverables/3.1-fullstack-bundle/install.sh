#!/usr/bin/env bash
# lex-private-distribution 一键安装脚本（离线 bundle）。
# 用法: ./install.sh [--version VERSION] [--data-tier reference|corpus|wenshu] [--offline]
# 门槛: 无 docker daemon / 无 bundle tarball / 解包失败 / 缺 compose 时如实退出，
#       不伪造安装成功（旧口径 `tar ... || true` 会把坏包当成已安装跑完并打印入口）。
# 绑定卷: lex-model-weights / lex-data-packages 是 external 卷，由本脚本按 .env 的
#       宿主机路径在安装机上 `docker volume create`——构建机不知道安装机路径，
#       把路径烘进 bundle 会让 up 在别的机器上炸（compose 里只留卷名）。

set -uo pipefail

VERSION="latest"
DATA_TIER="reference"
OFFLINE_MODE=false

while [[ $# -gt 0 ]]; do
    case "$1" in
        --version) VERSION="$2"; shift 2 ;;
        --data-tier) DATA_TIER="$2"; shift 2 ;;
        --offline) OFFLINE_MODE=true; shift ;;
        *) echo "未知参数: $1" >&2; exit 1 ;;
    esac
done

echo "[install] lex-private-distribution ${VERSION} (tier=${DATA_TIER}, offline=${OFFLINE_MODE})"

# 前置：docker / compose daemon
if ! command -v docker >/dev/null 2>&1; then
    echo "[install][BLOCKED_ENV] 本机无 docker（command not found），无法拉起 compose。" >&2
    echo "[install] 解除条件: 在离线交付机具备 docker/compose daemon，或由主控在隔离集群以 manifest 等价拓扑部署。" >&2
    exit 2
fi
if ! docker info >/dev/null 2>&1; then
    echo "[install][BLOCKED_ENV] docker daemon 不可用。" >&2
    exit 2
fi

BUNDLE="bundle-${VERSION}.tar.gz"
BUNDLE_DIR="bundle-${VERSION}"
if [[ ! -f "${BUNDLE}" ]]; then
    echo "[install][BLOCKED_ENV] 未找到 bundle 包: ${BUNDLE}" >&2
    echo "[install] 解除条件: 把 3.1 build-bundle.sh 产出的 bundle-${VERSION}.tar.gz 放到当前目录。" >&2
    exit 2
fi

mkdir -p "${BUNDLE_DIR}"
# 解包失败必须停：旧口径 `|| true` 吞掉坏包，目录里上一次的残留会被当成新安装跑完。
if ! tar -xzf "${BUNDLE}" -C "${BUNDLE_DIR}"; then
    echo "[install][FAIL] bundle 解包失败（包损坏或不是 tar.gz）: ${BUNDLE}" >&2
    echo "[install] 未安装任何服务；请重新取包或核对 sha256。" >&2
    exit 1
fi

# 首次运行：生成运行时 .env 并停下等填值。模板是 env.install.template（运行时键），
# 不是 env.bundle.template（构建期 *_IMAGE/*_DIGEST）——后者装起来必缺口令键。
if [[ ! -f ".env" ]]; then
    if [[ -f "${BUNDLE_DIR}/env.install.template" ]]; then
        cp "${BUNDLE_DIR}/env.install.template" ".env" || {
            echo "[install][FAIL] 无法写入 .env" >&2; exit 1; }
        echo "[install] 已生成 .env，请先填写 PG_PASSWORD/MINIO_PASSWORD/GRAFANA_PASSWORD 再继续。"
        exit 1
    fi
    echo "[install][FAIL] bundle 缺 env.install.template（构建器未打包运行时模板）" >&2
    exit 1
fi

if [[ ! -f "${BUNDLE_DIR}/docker-compose.yaml" ]]; then
    echo "[install][FAIL] bundle 缺 docker-compose.yaml（构建器未产出渲染后的 compose）" >&2
    echo "[install] 未安装任何服务。" >&2
    exit 1
fi

# 生成 compose 需要的 secret 文件（0600）；必填项缺失或仍为 changeme 即 exit 1
if [[ ! -f "${BUNDLE_DIR}/scripts/prepare-secrets.sh" ]]; then
    echo "[install][FAIL] bundle 缺 scripts/prepare-secrets.sh（构建器未打包静态资产）" >&2
    exit 1
fi
bash "${BUNDLE_DIR}/scripts/prepare-secrets.sh" ".env" "${BUNDLE_DIR}/secrets" || exit 1

# .env 读取：只取最后一次出现；支持 export 前缀、引号包裹（引号内 # 是值）
get_env() {
    local key="$1" raw value
    raw="$(sed -n -E "s/^[[:space:]]*(export[[:space:]]+)?${key}[[:space:]]*=[[:space:]]*//p" ".env" | tail -n 1)"
    case "${raw}" in
        \"*) value="${raw#\"}"; value="${value%%\"*}" ;;
        \'*) value="${raw#\'}"; value="${value%%\'*}" ;;
        *) value="${raw%%[[:space:]]#*}"; value="${value%"${value##*[![:space:]]}"}" ;;
    esac
    printf '%s\n' "${value}"
}

# 绑定卷按安装机路径创建；已存在且 device 不一致即 fail-closed（docker volume create
# 对同名卷会静默保留旧 opts，不检查就会把「换了路径没生效」当安装成功）。
ensure_bind_volume() { # $1=卷名 $2=宿主机路径
    local name="$1" path="$2" current
    if [[ ! -d "${path}" ]]; then
        echo "[install][WARN] 宿主机路径不存在: ${path}（docker up 时绑定挂载会失败，请先创建）" >&2
    fi
    if ! docker volume create --driver local --opt type=none --opt o=bind \
        --opt device="${path}" "${name}" >/dev/null; then
        echo "[install][FAIL] 创建绑定卷失败: ${name} -> ${path}" >&2
        exit 1
    fi
    current="$(docker volume inspect -f '{{ index .Options "device" }}' "${name}" 2>/dev/null || true)"
    if [[ -n "${current}" && "${current}" != "${path}" ]]; then
        echo "[install][FAIL] 卷 ${name} 已绑定到 ${current}，与 .env 的 ${path} 不一致。" >&2
        echo "[install] 先 docker volume rm ${name} 再重跑（宿主机数据不受影响）。" >&2
        exit 1
    fi
    return 0
}

MODEL_WEIGHTS_HOST_PATH="$(get_env MODEL_WEIGHTS_HOST_PATH)"
DATA_PACKAGES_HOST_PATH="$(get_env DATA_PACKAGES_HOST_PATH)"
MODEL_WEIGHTS_HOST_PATH="${MODEL_WEIGHTS_HOST_PATH:-/opt/lex/models}"
DATA_PACKAGES_HOST_PATH="${DATA_PACKAGES_HOST_PATH:-/opt/lex/data}"
ensure_bind_volume lex-model-weights "${MODEL_WEIGHTS_HOST_PATH}"
ensure_bind_volume lex-data-packages "${DATA_PACKAGES_HOST_PATH}"

if ! docker compose --env-file .env -f "${BUNDLE_DIR}/docker-compose.yaml" up -d; then
    if ! docker-compose --env-file .env -f "${BUNDLE_DIR}/docker-compose.yaml" up -d; then
        echo "[install][FAIL] docker compose up 失败；未安装成功，后续健康检查入口不得打印。" >&2
        exit 1
    fi
fi
echo "[install] 等待服务健康检查通过（轮询逻辑待隔离环境实测补全）。"
echo "[install] 入口: MCP :8080 / lawbench-api :8081 / gateway :8082 / supervisor :8083 / registry :8084"
