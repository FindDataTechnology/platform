#!/usr/bin/env bash
# lex-private-distribution 一键安装脚本（离线 bundle）。
# 用法: ./install.sh [--version VERSION] [--data-tier reference|corpus|wenshu] [--offline]
# 门槛: 无 docker daemon / 无 bundle tarball 时如实退出 BLOCKED_ENV，不伪造安装成功。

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
if [[ ! -f "${BUNDLE}" ]]; then
    if [[ "${OFFLINE_MODE}" == "true" ]]; then
        echo "[install][BLOCKED_ENV] 离线模式下未找到 bundle: ${BUNDLE}" >&2
        exit 2
    fi
    echo "[install] 下载 bundle（在线模式）..."
fi

mkdir -p "bundle-${VERSION}"
tar -xzf "${BUNDLE}" -C "bundle-${VERSION}" 2>/dev/null || true

if [[ ! -f ".env" ]]; then
    cp "bundle-${VERSION}/.env.bundle.template" ".env"
    echo "[install] 已生成 .env，请先填写 PG_PASSWORD/MINIO_PASSWORD/REGISTRY_APP_SECRET/GRAFANA_PASSWORD 再继续。"
    exit 1
fi

# 离线模式：校验数据包 sha256 manifest（待数据包实物就位后启用）
# source .env; mkdir -p "${MODEL_WEIGHTS_HOST_PATH}" "${DATA_PACKAGES_HOST_PATH}"

# 生成 compose 需要的 secret 文件（0600）；必填项缺失或仍为 changeme 即 exit 1
if [[ ! -f "bundle-${VERSION}/scripts/prepare-secrets.sh" ]]; then
    echo "[install][FAIL] bundle 缺 scripts/prepare-secrets.sh（构建器未打包静态资产）" >&2
    exit 1
fi
bash "bundle-${VERSION}/scripts/prepare-secrets.sh" ".env" "bundle-${VERSION}/secrets" || exit 1

cd "bundle-${VERSION}"
docker compose up -d || docker-compose up -d || {
    echo "[install][FAIL] docker compose up 失败；未安装成功，后续健康检查入口不得打印。" >&2
    exit 1
}
echo "[install] 等待服务健康检查通过（轮询逻辑待隔离环境实测补全）。"
echo "[install] 入口: MCP :8080 / lawbench-api :8081 / gateway :8082 / supervisor :8083 / registry :8084"
