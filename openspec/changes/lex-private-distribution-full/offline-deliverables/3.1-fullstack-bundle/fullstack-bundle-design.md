# 全栈入包 Bundle 设计（task 3.1）

> 壹座本地拓扑 + LawBench 应用栈 + legal MCP + 模型产物 + sidecars 进入版本化 bundle，
> 单机 docker-compose 一键安装；组件镜像 digest 锁定，CI 守卫拒绝云端专属依赖。

---

## 1. docker-compose.lex-full.yaml

```yaml
# lex-private-distribution full stack bundle — 单机拓扑渲染源（task 3.1）
#
# 版本: {{BUNDLE_VERSION}}（构建期由 fd-lex-bundle-builder 注入）
#
# 本文件是「渲染源」不是可直接 up 的 compose：所有双花括号占位由
# offline-deliverables/3.1-fullstack-bundle/scripts/render-compose.py 按构建环境注入，
# 任一占位缺失/为空即 fail-closed（exit 2），不会产出半成品 compose。
# 挂载路径（./prometheus.yml、./secrets/*.txt）相对 bundle 产物目录，不是本仓根目录。
#
# 副本纪律：本文件与
# openspec/changes/lex-private-distribution-full/offline-deliverables/3.1-fullstack-bundle/
# docker-compose.lex-full.yaml.template 必须逐字节一致（tests/test_compose_topology.py 强制）。
version: "3.9"

services:
  # ========== 基础设施 ==========
  postgres:
    image: "{{POSTGRES_IMAGE}}@{{POSTGRES_DIGEST}}"
    container_name: lex-postgres
    environment:
      POSTGRES_DB: fd_open_data
      POSTGRES_USER: fd
      POSTGRES_PASSWORD_FILE: /run/secrets/pg_password
    secrets:
      - pg_password
    volumes:
      - lex-pg-data:/var/lib/postgresql/data
      - ./init-sql:/docker-entrypoint-initdb.d:ro
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U fd -d fd_open_data"]
      interval: 10s
      timeout: 5s
      retries: 5
    networks:
      - lex-internal
    deploy:
      resources:
        limits:
          memory: 2G
        reservations:
          memory: 1G

  qdrant:
    image: "{{QDRANT_IMAGE}}@{{QDRANT_DIGEST}}"
    container_name: lex-qdrant
    volumes:
      - lex-qdrant-data:/qdrant/storage
    ports:
      - "6333:6333"
      - "6334:6334"
    healthcheck:
      test: ["CMD", "curl", "-f", "http://localhost:6333/health"]
      interval: 10s
      timeout: 5s
      retries: 5
    networks:
      - lex-internal
    deploy:
      resources:
        limits:
          memory: 4G
        reservations:
          memory: 2G

  minio:
    image: "{{MINIO_IMAGE}}@{{MINIO_DIGEST}}"
    container_name: lex-minio
    environment:
      MINIO_ROOT_USER_FILE: /run/secrets/minio_user
      MINIO_ROOT_PASSWORD_FILE: /run/secrets/minio_password
    secrets:
      - minio_user
      - minio_password
    volumes:
      - lex-minio-data:/data
    ports:
      - "9000:9000"
      - "9001:9001"
    healthcheck:
      test: ["CMD", "curl", "-f", "http://localhost:9000/minio/health/live"]
      interval: 10s
      timeout: 5s
      retries: 5
    networks:
      - lex-internal
    deploy:
      resources:
        limits:
          memory: 1G
        reservations:
          memory: 512M

  # ========== 法律检索 MCP（核心）==========
  fd-legal-search-mcp:
    image: "{{FD_LEGAL_SEARCH_MCP_IMAGE}}@{{FD_LEGAL_SEARCH_MCP_DIGEST}}"
    container_name: lex-legal-search-mcp
    environment:
      FD_OPEN_DATA_MCP_DATABASE_URL: "postgresql://fd:${PG_PASSWORD}@postgres:5432/fd_open_data"
      QDRANT_URL: http://qdrant:6333
      MINIO_ENDPOINT: minio:9000
      MINIO_ACCESS_KEY_FILE: /run/secrets/minio_user
      MINIO_SECRET_KEY_FILE: /run/secrets/minio_password
      FD_EMBEDDING_MODE: local
      FD_EMBEDDING_LOCAL_DIR: /models/qwen3-embedding-0.6b
      VLLM_MODEL_PATH: /models/lex-drafter-a-adapter
      VLLM_TENSOR_PARALLEL_SIZE: 1
      VLLM_GPU_MEMORY_UTILIZATION: 0.85
    secrets:
      - pg_password
      - minio_user
      - minio_password
    volumes:
      - lex-model-weights:/models:ro
      - lex-data-packages:/data:ro
    ports:
      - "8080:8080"
    healthcheck:
      test: ["CMD", "curl", "-f", "http://localhost:8080/health"]
      interval: 15s
      timeout: 10s
      retries: 3
    networks:
      - lex-internal
    deploy:
      resources:
        limits:
          memory: 16G
        reservations:
          memory: 8G
    depends_on:
      postgres:
        condition: service_healthy
      qdrant:
        condition: service_healthy
      minio:
        condition: service_healthy

  # ========== LawBench 应用栈 ==========
  lawbench-api:
    image: "{{LAWBENCH_API_IMAGE}}@{{LAWBENCH_API_DIGEST}}"
    container_name: lex-lawbench-api
    environment:
      DATABASE_URL: "postgresql://fd:${PG_PASSWORD}@postgres:5432/lawbench"
      FD_LEGAL_SEARCH_MCP_URL: http://fd-legal-search-mcp:8080
      # 离线单租户默认留空=关闭 Logto；需要接入时由构建方注入本地实例地址（不得指向云端）
      LOGTO_ENDPOINT: "{{LOGTO_ENDPOINT}}"
      LOGTO_APP_ID: "{{LOGTO_APP_ID}}"
      LOGTO_APP_SECRET_FILE: /run/secrets/logto_secret
    secrets:
      - pg_password
      - logto_secret
    ports:
      - "8081:8081"
    healthcheck:
      test: ["CMD", "curl", "-f", "http://localhost:8081/health"]
      interval: 15s
      timeout: 10s
      retries: 3
    networks:
      - lex-internal
    deploy:
      resources:
        limits:
          memory: 2G
        reservations:
          memory: 1G
    depends_on:
      postgres:
        condition: service_healthy
      fd-legal-search-mcp:
        condition: service_healthy

  lawbench-worker:
    image: "{{LAWBENCH_WORKER_IMAGE}}@{{LAWBENCH_WORKER_DIGEST}}"
    container_name: lex-lawbench-worker
    environment:
      DATABASE_URL: "postgresql://fd:${PG_PASSWORD}@postgres:5432/lawbench"
      FD_LEGAL_SEARCH_MCP_URL: http://fd-legal-search-mcp:8080
      CELERY_BROKER_URL: redis://redis:6379/0
      CELERY_RESULT_BACKEND: redis://redis:6379/1
    secrets:
      - pg_password
    networks:
      - lex-internal
    deploy:
      resources:
        limits:
          memory: 4G
        reservations:
          memory: 2G
    depends_on:
      - redis
      - fd-legal-search-mcp

  redis:
    image: "{{REDIS_IMAGE}}@{{REDIS_DIGEST}}"
    container_name: lex-redis
    volumes:
      - lex-redis-data:/data
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 10s
      timeout: 5s
      retries: 5
    networks:
      - lex-internal
    deploy:
      resources:
        limits:
          memory: 512M
        reservations:
          memory: 256M

  # ========== 壹座本地拓扑（Agent Fleet）==========
  fd-lex-fleet-supervisor:
    image: "{{FD_LEX_FLEET_SUPERVISOR_IMAGE}}@{{FD_LEX_FLEET_SUPERVISOR_DIGEST}}"
    container_name: lex-fleet-supervisor
    environment:
      FLEET_DB_URL: "postgresql://fd:${PG_PASSWORD}@postgres:5432/fleet"
      LAWBENCH_API_URL: http://lawbench-api:8081
      FD_LEGAL_SEARCH_MCP_URL: http://fd-legal-search-mcp:8080
      MCP_GATEWAY_URL: http://mcp-gateway:8082
    secrets:
      - pg_password
    ports:
      - "8083:8083"
    healthcheck:
      test: ["CMD", "curl", "-f", "http://localhost:8083/health"]
      interval: 15s
      timeout: 10s
      retries: 3
    networks:
      - lex-internal
    deploy:
      resources:
        limits:
          memory: 2G
        reservations:
          memory: 1G
    depends_on:
      postgres:
        condition: service_healthy
      lawbench-api:
        condition: service_healthy
      fd-legal-search-mcp:
        condition: service_healthy

  mcp-gateway:
    image: "{{MCP_GATEWAY_IMAGE}}@{{MCP_GATEWAY_DIGEST}}"
    container_name: lex-mcp-gateway
    environment:
      REGISTRY_URL: http://registry:8084
      LOGTO_ENDPOINT: "{{LOGTO_ENDPOINT}}"
    ports:
      - "8082:8082"
    healthcheck:
      test: ["CMD", "curl", "-f", "http://localhost:8082/health"]
      interval: 15s
      timeout: 10s
      retries: 3
    networks:
      - lex-internal
    deploy:
      resources:
        limits:
          memory: 512M
        reservations:
          memory: 256M

  registry:
    image: "{{REGISTRY_IMAGE}}@{{REGISTRY_DIGEST}}"
    container_name: lex-registry
    environment:
      DATABASE_URL: "postgresql://fd:${PG_PASSWORD}@postgres:5432/registry"
    secrets:
      - pg_password
    volumes:
      - lex-registry-data:/data
    ports:
      - "8084:8084"
    healthcheck:
      test: ["CMD", "curl", "-f", "http://localhost:8084/health"]
      interval: 15s
      timeout: 10s
      retries: 3
    networks:
      - lex-internal
    deploy:
      resources:
        limits:
          memory: 512M
        reservations:
          memory: 256M
    depends_on:
      postgres:
        condition: service_healthy

  # ========== 监控与运维（可选组件，不承载业务链路）==========
  prometheus:
    image: "{{PROMETHEUS_IMAGE}}@{{PROMETHEUS_DIGEST}}"
    container_name: lex-prometheus
    volumes:
      - ./prometheus.yml:/etc/prometheus/prometheus.yml:ro
      - lex-prometheus-data:/prometheus
    ports:
      - "9090:9090"
    networks:
      - lex-internal
    deploy:
      resources:
        limits:
          memory: 1G
        reservations:
          memory: 512M

  grafana:
    image: "{{GRAFANA_IMAGE}}@{{GRAFANA_DIGEST}}"
    container_name: lex-grafana
    environment:
      GF_SECURITY_ADMIN_PASSWORD__FILE: /run/secrets/grafana_password
    secrets:
      - grafana_password
    volumes:
      - lex-grafana-data:/var/lib/grafana
    ports:
      - "3000:3000"
    networks:
      - lex-internal
    deploy:
      resources:
        limits:
          memory: 512M
        reservations:
          memory: 256M

networks:
  lex-internal:
    driver: bridge
    ipam:
      config:
        - subnet: "{{LEX_SUBNET}}"

volumes:
  lex-pg-data:
  lex-qdrant-data:
  lex-minio-data:
  lex-redis-data:
  lex-registry-data:
  lex-prometheus-data:
  lex-grafana-data:
  # 绑定卷由 install.sh 在安装机创建（docker volume create --opt device=...）：
  # 构建机不知道安装机的宿主机路径，把路径烘进 bundle 会让 up 在别的机器上炸。
  lex-model-weights:
    external: true
    name: lex-model-weights
  lex-data-packages:
    external: true
    name: lex-data-packages

secrets:
  pg_password:
    file: ./secrets/pg_password.txt
  minio_user:
    file: ./secrets/minio_user.txt
  minio_password:
    file: ./secrets/minio_password.txt
  logto_secret:
    file: ./secrets/logto_secret.txt
  grafana_password:
    file: ./secrets/grafana_password.txt
```

**服务计数**：12 个（`postgres`/`qdrant`/`minio`/`redis` + legal MCP + lawbench api/worker + fleet-supervisor + mcp-gateway + registry + prometheus/grafana）。
`notes/TRIAGE-2026-12-07.md` 的「17 个服务」是初估，未落地 5 个候选，本文件与渲染源按 12 个对齐。

**三方一致**：本节代码块、`docker-compose.lex-full.yaml.template`、仓根 `docker-compose.lex-full.yaml` 必须逐字节一致，由 `tests/test_compose_topology.py` 强制；占位渲染由 `scripts/render-compose.py` fail-closed 完成（缺变量 exit 2，不再用 envsubst 静默产出半成品）。

---

## 2. Bundle Manifest Schema

**文件**: `bundle-manifest.schema.json`

```json
{
  "$schema": "http://json-schema.org/draft-07/schema#",
  "title": "Lex Private Distribution Bundle Manifest",
  "type": "object",
  "required": [
    "bundle_version",
    "build_timestamp",
    "builder_version",
    "components",
    "data_packages",
    "capabilities",
    "host_deltas",
    "provenance"
  ],
  "properties": {
    "bundle_version": {
      "type": "string",
      "pattern": "^\\d+\\.\\d+\\.\\d+(-[a-z0-9]+)?$",
      "description": "语义化版本，如 1.0.0-lex.1"
    },
    "build_timestamp": {
      "type": "string",
      "format": "date-time",
      "description": "ISO 8601 UTC 构建时间"
    },
    "builder_version": {
      "type": "string",
      "description": "构建器版本（fd-lex-bundle-builder git sha）"
    },
    "components": {
      "type": "array",
      "description": "所有容器镜像组件，按启动依赖序排序",
      "items": {
        "type": "object",
        "required": ["name", "image", "digest", "role"],
        "properties": {
          "name": { "type": "string" },
          "image": { "type": "string", "description": "镜像仓库路径，如 ccr.finddatatech.cloud/fd-lex/fd-legal-search-mcp" },
          "digest": { "type": "string", "pattern": "^sha256:[a-f0-9]{64}$", "description": "镜像 digest，不可变锁定" },
          "role": { "type": "string", "enum": ["infra", "core", "app", "fleet", "ops"] },
          "healthcheck": { "type": "string", "description": "健康检查端点" },
          "resources": {
            "type": "object",
            "properties": {
              "memory_limit": { "type": "string" },
              "memory_reservation": { "type": "string" }
            }
          }
        }
      }
    },
    "data_packages": {
      "type": "object",
      "description": "数据三档分层",
      "required": ["reference", "corpus", "wenshu"],
      "properties": {
        "reference": {
          "type": "object",
          "required": ["included", "components", "sha256_manifest"],
          "properties": {
            "included": { "const": true },
            "components": {
              "type": "array",
              "items": { "type": "string", "enum": ["law_db", "law_catalog", "guide_cases"] }
            },
            "sha256_manifest": { "type": "string", "description": "引用包文件级 sha256 清单路径" }
          }
        },
        "corpus": {
          "type": "object",
          "required": ["included", "sha256_manifest"],
          "properties": {
            "included": { "type": "boolean" },
            "sha256_manifest": { "type": "string" }
          }
        },
        "wenshu": {
          "type": "object",
          "required": ["included", "legal_review_record", "sha256_manifest"],
          "properties": {
            "included": { "type": "boolean" },
            "legal_review_record": { "type": "string", "description": "法务审核记录引用" },
            "sha256_manifest": { "type": "string" }
          }
        }
      }
    },
    "capabilities": {
      "type": "object",
      "description": "能力目录，含宿主差异标注",
      "required": ["public", "private", "host_deltas"],
      "properties": {
        "public": {
          "type": "array",
          "items": { "type": "string" },
          "description": "对外 scope 能力（registry lex 入口暴露）"
        },
        "private": {
          "type": "array",
          "items": { "type": "string" },
          "description": "私有化交付面能力（LawBench 全量 + fleet 管理）"
        },
        "host_deltas": {
          "type": "object",
          "description": "云端 vs 客户机房能力差异",
          "additionalProperties": {
            "type": "object",
            "properties": {
              "available": { "type": "boolean" },
              "reason": { "type": "string" }
            }
          }
        }
      }
    },
    "host_deltas": {
      "type": "object",
      "description": "宿主差异显式标注（与 capabilities.host_deltas 保持一致）",
      "required": ["cloud", "onprem"],
      "properties": {
        "cloud": {
          "type": "array",
          "items": { "type": "string" },
          "description": "云端专属能力（如托管 GPU 推理、托管对象存储）"
        },
        "onprem": {
          "type": "array",
          "items": { "type": "string" },
          "description": "客户机房专属能力（如本地模型推理、离线增量包）"
        }
      }
    },
    "provenance": {
      "type": "object",
      "required": ["source_repos", "build_command", "builder_sha"],
      "properties": {
        "source_repos": {
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "name": { "type": "string" },
              "url": { "type": "string" },
              "commit": { "type": "string" }
            }
          }
        },
        "build_command": { "type": "string" },
        "builder_sha": { "type": "string" }
      }
    }
  }
}
```

---

## 3. 构建器入口脚本骨架

> 以下为设计期骨架；**落地实件以 `scripts/build-bundle.sh` 为准**。实件差异：渲染改用
> `scripts/render-compose.py`（`{{VAR}}` 缺一即 exit 2）、CI 守卫在渲染前后各跑一次、
> 静态资产（prometheus.yml / install.sh / prepare-secrets.sh / 环境模板）随包拷贝。

**文件**: `scripts/build-bundle.sh`

```bash
#!/usr/bin/env bash
# fd-lex-bundle-builder: 构建 lex-private-distribution full stack bundle
# 产出: bundle tarball + manifest.json + provenance.json
# CI 守卫: 拒绝云端专属依赖、指名未解锁项

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(dirname "$SCRIPT_DIR")"
BUNDLE_VERSION="${1:-$(cat VERSION 2>/dev/null || echo '0.0.0-dev')}"
BUILD_TIMESTAMP="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
BUILDER_SHA="$(git rev-parse HEAD 2>/dev/null || echo 'unknown')"
BUILDER_VERSION="fd-lex-bundle-builder@${BUILDER_SHA}"

OUT_DIR="${ROOT_DIR}/dist/bundle-${BUNDLE_VERSION}"
mkdir -p "${OUT_DIR}"

echo "[build] Bundle version: ${BUNDLE_VERSION}"
echo "[build] Builder: ${BUILDER_VERSION}"
echo "[build] Output: ${OUT_DIR}"

# 1. 解析组件镜像 digest（从 fd-infra-deploy/values.yaml 或镜像仓库 API）
echo "[build] Resolving image digests..."
# TODO: 实现镜像 digest 解析逻辑
# 示例: POSTGRES_DIGEST=$(crane digest ccr.finddatatech.cloud/library/postgres:16)

# 2. CI 守卫：检查云端专属依赖
echo "[build] Running CI guards..."
# - 扫描 docker-compose 模板中的云端专属配置（如 cloud-specific volumes, managed services）
# - 扫描镜像标签是否包含 cloud-only 标记
# - 对未解锁项（如托管 GPU 推理）产出警告清单而非静默放行
# TODO: 实现 guard 逻辑

# 3. 渲染 docker-compose（注入 digest、版本、路径）
echo "[build] Rendering docker-compose..."
envsubst < "${ROOT_DIR}/docker-compose.lex-full.yaml.template" > "${OUT_DIR}/docker-compose.yaml"

# 4. 生成 bundle manifest
echo "[build] Generating bundle manifest..."
cat > "${OUT_DIR}/bundle-manifest.json" <<EOF
{
  "bundle_version": "${BUNDLE_VERSION}",
  "build_timestamp": "${BUILD_TIMESTAMP}",
  "builder_version": "${BUILDER_VERSION}",
  "components": [],  # TODO: 从解析的 digest 填充
  "data_packages": {
    "reference": { "included": true, "components": ["law_db", "law_catalog", "guide_cases"], "sha256_manifest": "data/reference/sha256-manifest.json" },
    "corpus": { "included": true, "sha256_manifest": "data/corpus/sha256-manifest.json" },
    "wenshu": { "included": false, "legal_review_record": "", "sha256_manifest": "" }
  },
  "capabilities": {
    "public": ["law_search", "law_read", "law_semantic_search", "guide_cases_search", "wenshu_search", "law_reference"],
    "private": ["law_search", "law_read", "law_semantic_search", "guide_cases_search", "wenshu_search", "law_reference", "contract_generate", "contract_review", "rubric_manage", "prompt_manage", "tag_manage", "fleet_manage"],
    "host_deltas": {
      "cloud_gpu_inference": { "available": false, "reason": "requires managed GPU pool" },
      "cloud_managed_storage": { "available": false, "reason": "requires managed object storage" },
      "onprem_local_inference": { "available": true, "reason": "bundled vLLM/llama.cpp" },
      "onprem_offline_incremental": { "available": true, "reason": "bundled incremental channel" }
    }
  },
  "host_deltas": {
    "cloud": ["managed_gpu_inference", "managed_object_storage", "managed_postgres"],
    "onprem": ["local_model_inference", "offline_incremental_channel", "full_data_sovereignty"]
  },
  "provenance": {
    "source_repos": [
      { "name": "fd-lex", "url": "https://gitee.com/FindDataTechnology/fd-lex", "commit": "${BUILDER_SHA}" },
      { "name": "fd-legal-search-mcp", "url": "https://gitee.com/FindDataTechnology/fd-legal-search-mcp", "commit": "TBD" },
      { "name": "law-bench", "url": "https://github.com/FindDataTechnology/law-bench", "commit": "TBD" }
    ],
    "build_command": "./scripts/build-bundle.sh ${BUNDLE_VERSION}",
    "builder_sha": "${BUILDER_SHA}"
  }
}
EOF

# 5. 校验 manifest schema
echo "[build] Validating manifest schema..."
python3 -c "
import json, jsonschema
with open('${OUT_DIR}/bundle-manifest.json') as f:
    manifest = json.load(f)
with open('${ROOT_DIR}/bundle-manifest.schema.json') as f:
    schema = json.load(f)
jsonschema.validate(manifest, schema)
print('Manifest schema OK')
"

# 6. 打包产出
echo "[build] Creating bundle tarball..."
tar -czf "${OUT_DIR}.tar.gz" -C "${OUT_DIR}" .

# 7. 生成 provenance 记录
echo "[build] Generating provenance..."
cat > "${OUT_DIR}/provenance.json" <<EOF
{
  "bundle_version": "${BUNDLE_VERSION}",
  "build_timestamp": "${BUILD_TIMESTAMP}",
  "builder_version": "${BUILDER_VERSION}",
  "bundle_sha256": "$(sha256sum "${OUT_DIR}.tar.gz" | cut -d' ' -f1)",
  "components_sha256": {},  # TODO: 各组件 digest
  "data_packages_sha256": {}  # TODO: 数据包 sha256
}
EOF

echo "[build] Done. Bundle: ${OUT_DIR}.tar.gz"
echo "[build] Manifest: ${OUT_DIR}/bundle-manifest.json"
echo "[build] Provenance: ${OUT_DIR}/provenance.json"
```

---

## 4. CI 守卫规则骨架

**文件**: `scripts/ci-guards.sh`

```bash
#!/usr/bin/env bash
# CI 守卫：拒绝云端专属依赖、指名未解锁项
# 在 build-bundle.sh 中调用，也可独立在 CI 中运行

set -euo pipefail

COMPOSE_FILE="${1:-docker-compose.lex-full.yaml}"
FAILURES=0
WARNINGS=0

echo "[guard] Checking ${COMPOSE_FILE}..."

# 1. 检查是否使用 managed service 配置（如 AWS RDS, GCP Cloud SQL 等）
if grep -qE "(rds\.amazonaws\.com|cloudsql\.googleapis\.com|managed-)" "${COMPOSE_FILE}"; then
    echo "[guard][FAIL] Found managed service endpoint in compose" >&2
    ((FAILURES++))
fi

# 2. 检查是否有 cloud-only 卷驱动
if grep -qE "driver:.*(aws|gcp|azure|cloud)" "${COMPOSE_FILE}"; then
    echo "[guard][FAIL] Found cloud-specific volume driver" >&2
    ((FAILURES++))
fi

# 3. 检查镜像是否来自公共仓库而非私有 CCR（允许基础设施镜像如 postgres/redis 来自 Docker Hub）
PUBLIC_IMAGES=$(grep "image:" "${COMPOSE_FILE}" | grep -vE "(postgres|redis|minio|qdrant|prometheus|grafana)" | grep -v "ccr\.finddatatech\.cloud" || true)
if [[ -n "${PUBLIC_IMAGES}" ]]; then
    echo "[guard][WARN] Non-CCR images detected (may be OK for base infra):" >&2
    echo "${PUBLIC_IMAGES}" >&2
    ((WARNINGS++))
fi

# 4. 检查未解锁云依赖声明（在 compose 中以 label 标注）
UNLOCKED=$(grep -A2 "labels:" "${COMPOSE_FILE}" | grep "cloud.unlocked=false" || true)
if [[ -n "${UNLOCKED}" ]]; then
    echo "[guard][WARN] Unlocked cloud dependencies declared:" >&2
    echo "${UNLOCKED}" >&2
    ((WARNINGS++))
fi

# 5. 检查必需 secret 是否定义
REQUIRED_SECRETS=("pg_password" "minio_user" "minio_password")
for secret in "${REQUIRED_SECRETS[@]}"; do
    if ! grep -q "^\s*${secret}:" "${COMPOSE_FILE}"; then
        echo "[guard][FAIL] Required secret '${secret}' not defined" >&2
        ((FAILURES++))
    fi
done

# 6. 检查健康检查是否定义
SERVICES_WITHOUT_HEALTHCHECK=$(awk '/^  [a-z-]+:/{svc=$1} /healthcheck:/{print svc; svc=""} END{if(svc) print svc}' "${COMPOSE_FILE}" | grep -v "^\s*$" || true)
if [[ -n "${SERVICES_WITHOUT_HEALTHCHECK}" ]]; then
    echo "[guard][WARN] Services without healthcheck:" >&2
    echo "${SERVICES_WITHOUT_HEALTHCHECK}" >&2
    ((WARNINGS++))
fi

echo "[guard] Failures: ${FAILURES}, Warnings: ${WARNINGS}"

if [[ ${FAILURES} -gt 0 ]]; then
    echo "[guard] FAILED: Cloud-specific dependencies detected" >&2
    exit 1
fi

if [[ ${WARNINGS} -gt 0 ]]; then
    echo "[guard] PASSED WITH WARNINGS: Unlocked cloud dependencies named" >&2
    # 不阻塞构建，但输出警告供人工审核
fi

echo "[guard] PASSED"
exit 0
```

---

## 5. 环境变量模板

**文件**: `env.install.template`（运行时键；构建期键 `*_IMAGE/*_DIGEST` 见 `env.bundle.template`）

> 两个模板不可互换：拿构建模板当运行时模板，`install.sh` 生成的 `.env` 会一个口令键都没有；
> 拿运行时模板当构建模板，`render-compose.py` 会因缺 `*_IMAGE/*_DIGEST` 直接 exit 2。
> 原文写作 `.env.bundle.template`——该名被 `.gitignore:16` 的 `.env.*` 吞掉，从未随包，
> 首次安装 cp 必失败，故运行时模板改名为 `env.install.template`。

```bash
# fd-lex bundle 运行时配置模板（install.sh 首次运行时复制为 .env）。
# 填好本文件中的口令后重跑 install.sh：prepare-secrets.sh 会校验必填项并生成
# secrets/*.txt（0600），随后 docker compose 才会拉起。
# 注意：本模板是**运行时**变量；构建期变量（*_IMAGE / *_DIGEST / *_HOST_PATH）见
# env.bundle.template，两者不可互换——旧口径拿构建模板当运行时模板，守卫列举的
# 宿主机路径与口令键一个都不在，装起来即缺项。

BUNDLE_VERSION=1.0.0-lex.1

# 数据库（必填，changeme 会被拒绝）
PG_PASSWORD=changeme

# MinIO（随包本地对象存储；必填）
MINIO_USER=minioadmin
MINIO_PASSWORD=changeme

# 认证网关（离线单租户默认关闭：LOGTO_ENDPOINT 留空；
# 需要时填本地实例地址，禁止指向云端 auth.finddatatech.cloud）
LOGTO_ENDPOINT=
LOGTO_APP_ID=lex-onprem
LOGTO_APP_SECRET=changeme

# Grafana（必填）
GRAFANA_PASSWORD=changeme

# 模型权重宿主机路径（bind mount 到容器 /models；依赖 1.1/2.1 产物就位）
MODEL_WEIGHTS_HOST_PATH=/opt/lex/models
# 数据包宿主机路径（bind mount 到容器 /data）
DATA_PACKAGES_HOST_PATH=/opt/lex/data

# 网络子网（避免与宿主机冲突）
LEX_SUBNET=172.28.0.0/16
```

**模板与设计块一致**：本节代码块与 `env.install.template` 必须逐字节一致，由
`tests/test_compose_topology.py::test_design_runtime_env_block_matches_template` 强制。

---

## 6. 安装入口脚本

> 以下为设计期骨架；**落地实件以 `install.sh` 为准**：`.env` 就位后调用
> `scripts/prepare-secrets.sh` 生成 5 个 0600 secret 文件（必填缺失/`changeme` 占位即 exit 1），
> 再按 `.env` 的宿主机路径创建两个 external 绑定卷（`lex-model-weights` /
> `lex-data-packages`，已在卷上绑定到别的路径即 exit 1），最后 `docker compose up -d`。

**文件**: `install.sh`

```bash
#!/usr/bin/env bash
# lex-private-distribution 一键安装脚本
# 用法: ./install.sh [--version VERSION] [--data-tier reference|corpus|wenshu] [--offline]

set -euo pipefail

VERSION="${1:-latest}"
DATA_TIER="${2:-reference}"
OFFLINE_MODE=false

if [[ "${3:-}" == "--offline" ]]; then
    OFFLINE_MODE=true
fi

echo "[install] Installing lex-private-distribution ${VERSION} (data tier: ${DATA_TIER})"

# 1. 解压 bundle
if [[ ! -f "bundle-${VERSION}.tar.gz" ]]; then
    if [[ "${OFFLINE_MODE}" == "true" ]]; then
        echo "[install][ERROR] Bundle tarball not found (offline mode)" >&2
        exit 1
    fi
    echo "[install] Downloading bundle..."
    # TODO: 从分发端点下载
fi

tar -xzf "bundle-${VERSION}.tar.gz" -C "bundle-${VERSION}"

# 2. 生成 .env
if [[ ! -f ".env" ]]; then
    cp "bundle-${VERSION}/env.install.template" ".env"
    echo "[install] Generated .env from template. Please edit secrets before continuing."
    echo "[install] Required: PG_PASSWORD, MINIO_PASSWORD, LOGTO_APP_SECRET, GRAFANA_PASSWORD"
    exit 1
fi

# 3. 按安装机路径创建 external 绑定卷（构建期不烘路径）
source .env
docker volume create --driver local --opt type=none --opt o=bind \
    --opt device="${MODEL_WEIGHTS_HOST_PATH}" lex-model-weights
docker volume create --driver local --opt type=none --opt o=bind \
    --opt device="${DATA_PACKAGES_HOST_PATH}" lex-data-packages

# 4. 若离线模式，校验数据包完整性
if [[ "${OFFLINE_MODE}" == "true" ]]; then
    echo "[install] Verifying data package integrity..."
    # TODO: 校验 sha256 manifest
fi

# 5. 启动
cd "bundle-${VERSION}"
docker-compose up -d

# 6. 等待健康检查通过
echo "[install] Waiting for services to be healthy..."
# TODO: 实现健康检查轮询

echo "[install] Installation complete!"
echo "[install] Access points:"
echo "  - fd-legal-search-mcp: http://localhost:8080"
echo "  - lawbench-api: http://localhost:8081"
echo "  - mcp-gateway: http://localhost:8082"
echo "  - fleet-supervisor: http://localhost:8083"
echo "  - registry: http://localhost:8084"
echo "  - grafana: http://localhost:3000"
echo "  - prometheus: http://localhost:9090"
```

---

## 7. 验收检查清单（对应 task 3.1 验收条件）

| 检查项 | 预期结果 | 验收命令 |
|---|---|---|
| 单机 docker-compose 启动 | 所有服务 healthy | `docker-compose ps` |
| 法条检索可用 | 返回结果含 provenance 三件套 | `curl -X POST localhost:8080/tools/law_search ...` |
| 类案检索可用 | 返回稳定标识、口径时间 | `curl -X POST localhost:8080/tools/guide_cases_search ...` |
| 指导案例检索可用 | 同上 | `curl -X POST localhost:8080/tools/wenshu_search ...` |
| 合同生成可用 | 生成合同含条级引用 | `curl -X POST localhost:8081/api/contract/generate ...` |
| 本地 embedding 语义检索可用 | 无外网返回结果 | `curl -X POST localhost:8080/tools/law_semantic_search ...` |
| provenance 三件套在离线环境返回 | source/stable_id/as_of 全部非空 | 检查上述工具响应 |
| 组件镜像 digest 锁定 | compose 中均为 `@sha256:...` | `grep @sha256 docker-compose.yaml` |
| CI 守卫拒绝云端专属依赖 | 注入云专属配置构建失败 | `./scripts/ci-guards.sh docker-compose.yaml.cloud` |
| 注入云专属依赖的构建用例为红 | 同上 | 同上 |
