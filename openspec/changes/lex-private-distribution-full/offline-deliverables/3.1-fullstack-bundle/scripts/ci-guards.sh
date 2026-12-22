#!/usr/bin/env bash
# CI 守卫：拒绝云端专属依赖、指名未解锁项、校验 digest 锁定与 secret 注入。
# 用法: ./ci-guards.sh <docker-compose.yaml> [--strict]
# 退出码: 0=通过(可带 WARN)  1=存在 FAIL(云端专属依赖/未锁 digest/缺 secret)
# 说明: 本脚本纯静态检查，不依赖 docker/daemon，可在本机 CI 离线运行。

set -uo pipefail

COMPOSE_FILE="${1:-}"
STRICT="${2:-}"
FAILURES=0
WARNINGS=0

if [[ -z "${COMPOSE_FILE}" || ! -f "${COMPOSE_FILE}" ]]; then
    echo "[guard][FAIL] compose 文件不存在: ${COMPOSE_FILE:-<未给>}" >&2
    exit 1
fi

echo "[guard] 检查 ${COMPOSE_FILE}"

# 1. 云端专属 / 外部托管端点（离线 bundle 不允许出现）
#    命中即 FAIL，并指名命中的行。匹配一律不区分大小写：实测 RDS.AMAZONAWS.COM
#    这类大写写法从 grep -F 下漏过，整个 bundle 带着云数据库地址被判 PASS。
CLOUD_ENDPOINTS=(
    "rds.amazonaws.com"
    "cloudsql.googleapis.com"
    "api.siliconflow.cn"
    "api.openai.com"
    "api.deepseek.com"
    "api.anthropic.com"
    "logto.io"
    "logto.app"
    "finddatatech.cloud"
    "file.finddatatech.cloud"
    "auth.finddatatech.cloud"
)
for ep in "${CLOUD_ENDPOINTS[@]}"; do
    if grep -niF "${ep}" "${COMPOSE_FILE}" >/dev/null 2>&1; then
        echo "[guard][FAIL] 命中云端专属/外部托管端点 '${ep}':" >&2
        grep -niF "${ep}" "${COMPOSE_FILE}" | sed 's/^/      /' >&2
        FAILURES=$((FAILURES+1))
    fi
done

# 2. 云厂商卷驱动
if grep -nE "driver:[[:space:]]*(aws|gcp|azure|cloud|efs|ebs|pd)" "${COMPOSE_FILE}" >/dev/null 2>&1; then
    echo "[guard][FAIL] 发现云厂商专属卷驱动:" >&2
    grep -nE "driver:[[:space:]]*(aws|gcp|azure|cloud|efs|ebs|pd)" "${COMPOSE_FILE}" | sed 's/^/      /' >&2
    FAILURES=$((FAILURES+1))
fi

# 3. 镜像 digest 锁定检查
#    基础设施基础镜像(允许来自公共仓库)；业务/应用镜像必须来自私有 CCR 且 @sha256 锁定。
INFRA_RE='^(postgres|redis|qdrant|minio|prometheus|grafana|alpine|node|postgres:|pgvector|nginx|busybox)$'
while IFS= read -r imgline; do
    [[ -z "${imgline}" ]] && continue
    img="$(printf '%s' "${imgline}" | sed -E 's/^[[:space:]]*image:[[:space:]]*//; s/[[:space:]]*#.*$//; s/^"//; s/"$//; s/^'"'"'//; s/'"'"'$//')"
    # 占位模板({{...}})在构建期才渲染，守卫只 WARN 提示未解析
    if [[ "${img}" == *"{{"* ]]; then
        echo "[guard][WARN] 镜像仍为构建期占位(未解析 digest): ${img}" >&2
        WARNINGS=$((WARNINGS+1))
        continue
    fi
    base="$(printf '%s' "${img}" | sed -E 's#.*/##; s/@.*//; s/:.*//')"
    # 「锁了 digest」必须是合法的 sha256:64hex，不是只要出现 `@sha256:`：
    # `@sha256:zzz` 旧口径算已锁，业务镜像的不可变锁形同虚设（实测 PASS）。
    has_digest=0
    [[ "${img}" =~ @sha256:[0-9a-f]{64}$ ]] && has_digest=1
    malformed_digest=0
    [[ "${img}" == *"@sha256:"* && ${has_digest} -eq 0 ]] && malformed_digest=1
    if [[ "${base}" =~ ${INFRA_RE} ]]; then
        if [[ ${malformed_digest} -eq 1 ]]; then
            # 带 `@sha256:` 却是垃圾值，不是「没锁」而是「锁错了」：WARN 会被 strict 之外的
            # 默认运行当通过放过（实测 `postgres@sha256:zzz` 旧口径只 WARN、exit 0）。
            echo "[guard][FAIL] 基础镜像 digest 非法(须 sha256:64hex): ${img}" >&2
            FAILURES=$((FAILURES+1))
        elif [[ ${has_digest} -eq 0 ]]; then
            echo "[guard][WARN] 基础镜像未锁 digest(可接受,建议锁定): ${img}" >&2
            WARNINGS=$((WARNINGS+1))
        fi
        continue
    fi
    # 业务镜像
    if [[ ${malformed_digest} -eq 1 ]]; then
        echo "[guard][FAIL] 业务镜像 digest 非法(须 sha256:64hex): ${img}" >&2
        FAILURES=$((FAILURES+1))
        continue
    fi
    if [[ ${has_digest} -eq 0 ]]; then
        echo "[guard][FAIL] 业务镜像未锁 @sha256 digest: ${img}" >&2
        FAILURES=$((FAILURES+1))
    fi
    if [[ "${img}" != *"ccr.ccs.tencentyun.com"* && "${img}" != *"registry.local"* ]]; then
        echo "[guard][FAIL] 业务镜像不在私有仓库(CCR/registry.local): ${img}" >&2
        FAILURES=$((FAILURES+1))
    fi
done < <(grep -nE "^[[:space:]]*image:" "${COMPOSE_FILE}")

# 4. 必需 secret 定义
REQUIRED_SECRETS=("pg_password" "minio_user" "minio_password")
for sec in "${REQUIRED_SECRETS[@]}"; do
    if ! grep -qE "^[[:space:]]*${sec}:" "${COMPOSE_FILE}"; then
        echo "[guard][FAIL] 必需 secret '${sec}' 未定义" >&2
        FAILURES=$((FAILURES+1))
    fi
done

# 5. 明文密钥硬编码检查（值不得是字面量口令，须走 _FILE / secret；兼容 = 与 YAML : 写法）
# 旧口径要求 8 个连续无空格字符，`"my secret pass 2026"` 这类含空格口令被放行；现只判
# 「冒号后有非空字面量」。只取正则命中的片段（-o）再按片段过滤豁免：同一行既有明文
# 密钥又有 OTHER_PASSWORD_FILE 引用时，旧口径整行被豁免、真密钥盖绿（实测，must-fix；
# 同 run-offline-smoke.sh SMK-20 已修，此处漏修）。
# 值首字符排除 $ { —— 模板占位（${VAR}/{{VAR}}）与注释不误报。
SECRET_RE='(PASSWORD|SECRET|API_KEY|TOKEN)[=:][[:space:]]*["'"'"']?[^[:space:]"'"'"'#$\{]'
SECRET_SKIP='_FILE|secretKeyRef|valueFrom'
# 不区分大小写：design §安全与隔离（SMK-20）的 grep 本就是 `(password|secret|key)`；
# 旧口径只认大写，`password: hunter2` / `secret: x` 整条漏判（实测 PASS）。
secret_hits="$(grep -hoiE "${SECRET_RE}" "${COMPOSE_FILE}" 2>/dev/null \
    | grep -viE "${SECRET_SKIP}" || true)"
if [[ -n "${secret_hits}" ]]; then
    echo "[guard][FAIL] 发现疑似明文密钥硬编码:" >&2
    printf '%s\n' "${secret_hits}" | sed 's/^/      /' >&2
    FAILURES=$((FAILURES+1))
fi

echo "[guard] Failures: ${FAILURES}, Warnings: ${WARNINGS}"

if [[ ${FAILURES} -gt 0 ]]; then
    echo "[guard] FAILED: 云端专属依赖 / 未锁 digest / 缺 secret / 明文密钥" >&2
    exit 1
fi
if [[ ${WARNINGS} -gt 0 && "${STRICT}" == "--strict" ]]; then
    echo "[guard] FAILED(strict): 存在未消解告警" >&2
    exit 1
fi
echo "[guard] PASSED"
exit 0
