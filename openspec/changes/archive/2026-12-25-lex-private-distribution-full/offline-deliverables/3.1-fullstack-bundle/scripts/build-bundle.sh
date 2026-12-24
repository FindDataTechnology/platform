#!/usr/bin/env bash
# fd-lex-bundle-builder: 构建 lex-private-distribution full stack bundle。
# 产出: dist/bundle-<version>/ (docker-compose.yaml + bundle-manifest.json + provenance.json) + tarball。
# 门槛: 本地无 docker/daemon、无 digest 解析工具时，脚本如实退出 BLOCKED_ENV，不伪造产物。
# 用法: ./build-bundle.sh [BUNDLE_VERSION]
#
# 渲染: compose 模板里的 {{VAR}} 全部由 scripts/render-compose.py 注入；
#       构建环境（镜像名/digest/版本/网络）写在 bundle-build.env（种子=env.bundle.template），
#       缺一个占位即 exit 2。安装机相关的宿主机路径不在构建期渲染（见 env.bundle.template）。
#       原实现用 envsubst 渲染 {{VAR}}，一个都替换不了却仍写「成功」的半成品，已废弃。
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(dirname "${SCRIPT_DIR}")"
BUNDLE_VERSION="${1:-$(cat "${ROOT_DIR}/VERSION" 2>/dev/null || echo '0.0.0-dev')}"
BUILD_TIMESTAMP="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
BUILDER_SHA="$(git -C "${ROOT_DIR}" rev-parse HEAD 2>/dev/null || echo 'unknown')"
BUILD_ENV="${BUILD_ENV:-${ROOT_DIR}/bundle-build.env}"
TEMPLATE="${ROOT_DIR}/docker-compose.lex-full.yaml.template"

BLOCKED=()
need_cmd() { command -v "$1" >/dev/null 2>&1 || BLOCKED+=("$1"); }

# ---- 前置门槛检查（离线可静态完成的部分除外）----
need_cmd docker          # 镜像构建/导出需要 daemon
need_cmd jq
need_cmd python3
# digest 解析工具二选一：crane 或 docker（docker 已在上面检查）
command -v crane >/dev/null 2>&1 || BLOCKED+=("crane(或用 docker 拉取后读 imageID digest)")

if [[ ${#BLOCKED[@]} -gt 0 ]]; then
    echo "[build][BLOCKED_ENV] 缺少构建前置: ${BLOCKED[*]}" >&2
    echo "[build] 解除条件: 在具备 docker daemon 的构建机/集群(或提供 crane)上，解析各组件镜像 @sha256 digest 后重跑本脚本。" >&2
    echo "[build] 持有人: 集群/构建环境持有人 + 主控镜像出货。本机仅完成守卫与 manifest 静态校验(见 reports/3.1-fullstack-bundle.md)。" >&2
    exit 2
fi

# 1. 解析组件 digest（占位：构建机上用 crane digest <image:tag> 填充 bundle-build.env）
echo "[build] Resolving image digests..."

# 2. 构建环境：镜像名/digest 必须齐，缺项在渲染前就失败
if [[ ! -f "${BUILD_ENV}" ]]; then
    echo "[build][BLOCKED_ENV] 缺构建环境文件: ${BUILD_ENV}" >&2
    echo "[build] 解除条件: cp env.bundle.template bundle-build.env，由构建机解析镜像 digest 后填入 *_DIGEST。" >&2
    exit 2
fi
python3 "${SCRIPT_DIR}/render-compose.py" "${TEMPLATE}" --check --allow-empty LOGTO_ENDPOINT --env-file "${BUILD_ENV}" || exit $?
# 不 source 构建环境：env 文件里的值不执行命令替换，也不允许覆盖命令行给的
# BUNDLE_VERSION（旧口径 `. ${BUILD_ENV}` 后 env 里的 BUNDLE_VERSION 赢过 CLI 参数，
# 打的包名与调用者要求的不一致）。只把 *_IMAGE 对导出给后续 ci-guards 的镜像解析。
while IFS='=' read -r env_key env_value; do
    [[ "${env_key}" =~ ^[A-Z][A-Z0-9_]*_IMAGE$ ]] || continue
    export "${env_key}=${env_value//\"/}"
done < "${BUILD_ENV}"
export BUNDLE_VERSION

# 3. CI 守卫（模板级：云端专属依赖 / secret 规则先红）
echo "[build] Running CI guards (template)..."
bash "${SCRIPT_DIR}/ci-guards.sh" "${TEMPLATE}" || exit 1

# 4. 渲染 compose（fail-closed：占位缺失/为空即 exit 2，绝不产出半成品）
OUT_DIR="${ROOT_DIR}/dist/bundle-${BUNDLE_VERSION}"
mkdir -p "${OUT_DIR}"
echo "[build] Rendering compose..."
python3 "${SCRIPT_DIR}/render-compose.py" "${TEMPLATE}" "${OUT_DIR}/docker-compose.yaml" --allow-empty LOGTO_ENDPOINT --env-file "${BUILD_ENV}" || exit $?

# 5. 渲染后再跑一次守卫：此时镜像必须已解析（未锁 digest 的业务镜像会在这里红）
echo "[build] Running CI guards (rendered)..."
bash "${SCRIPT_DIR}/ci-guards.sh" "${OUT_DIR}/docker-compose.yaml" || exit 1

# 6. 静态资产：安装器 / secret 准备 / Prometheus 抓取配置 / 运行时环境模板
#    （运行时模板是 env.install.template；env.bundle.template 是构建期 *_IMAGE/*_DIGEST，
#     打进去会让 install.sh 生成的 .env 一个口令键都没有。）
for asset in prometheus.yml install.sh env.install.template; do
    cp "${ROOT_DIR}/${asset}" "${OUT_DIR}/${asset}" || exit 1
done
cp -R "${ROOT_DIR}/init-sql" "${OUT_DIR}/init-sql" || exit 1
mkdir -p "${OUT_DIR}/scripts"
cp "${SCRIPT_DIR}/prepare-secrets.sh" "${OUT_DIR}/scripts/prepare-secrets.sh" || exit 1

# 6b. 数据包：reference 是离线供给的地基（schema `included: const true`）。
#     旧口径把它写成 included=false/components=[]，自家 validate-manifest.py 必然判红
#     ——构建到一个「生成即不可校验」的 manifest。现在三种情况明确分流：
#       缺 reference 清单 / 没有任何已知数据组件 -> BLOCKED_ENV(2)，不产出半成品；
#       corpus / wenshu 按实有文件声明 included，清单路径指向随包真实文件。
DATA_SRC="${BUNDLE_DATA_DIR:-${ROOT_DIR}/data}"
REF_DIR="${DATA_SRC}/reference"
if [[ ! -f "${REF_DIR}/sha256-manifest.json" ]]; then
    echo "[build][BLOCKED_ENV] 缺引用数据包清单: ${REF_DIR}/sha256-manifest.json" >&2
    echo "[build] 解除条件: 把离线引用数据包（law_db / law_catalog / guide_cases）与文件级 sha256 清单放到 ${DATA_SRC}/reference/ 后重跑。" >&2
    exit 2
fi
REF_COMPONENTS=""
for component in law_db law_catalog guide_cases; do
    if [[ -d "${REF_DIR}/${component}" ]]; then
        REF_COMPONENTS="${REF_COMPONENTS}${component},"
    fi
done
REF_COMPONENTS="${REF_COMPONENTS%,}"
if [[ -z "${REF_COMPONENTS}" ]]; then
    echo "[build][BLOCKED_ENV] 引用数据包没有任何已知组件（law_db / law_catalog / guide_cases）: ${REF_DIR}" >&2
    echo "[build] 解除条件: 按设计 §2 的数据组件布局放置至少一个组件目录后重跑。" >&2
    exit 2
fi
CORPUS_MANIFEST=""
if [[ -f "${DATA_SRC}/corpus/sha256-manifest.json" ]]; then
    CORPUS_MANIFEST="data/corpus/sha256-manifest.json"
fi
WENSHU_MANIFEST=""
WENSHU_RECORD=""
if [[ -f "${DATA_SRC}/wenshu/sha256-manifest.json" ]]; then
    if [[ ! -f "${DATA_SRC}/wenshu/legal-review.md" ]]; then
        echo "[build][BLOCKED_ENV] wenshu 数据包随包但缺法务审核记录: ${DATA_SRC}/wenshu/legal-review.md" >&2
        echo "[build] 解除条件: 补齐法务审核记录后重跑（included=true 必须有审核记录）。" >&2
        exit 2
    fi
    WENSHU_MANIFEST="data/wenshu/sha256-manifest.json"
    WENSHU_RECORD="data/wenshu/legal-review.md"
fi
# 清单里声明的路径必须真实随包：只写路径不拷文件，验机读到的就是悬空引用。
mkdir -p "${OUT_DIR}/data"
cp -R "${REF_DIR}" "${OUT_DIR}/data/reference" || exit 1
[[ -n "${CORPUS_MANIFEST}" ]] && { cp -R "${DATA_SRC}/corpus" "${OUT_DIR}/data/corpus" || exit 1; }
[[ -n "${WENSHU_MANIFEST}" ]] && { cp -R "${DATA_SRC}/wenshu" "${OUT_DIR}/data/wenshu" || exit 1; }

# 7. 生成并校验 manifest（由构建期数据填充 components/digest；旧口径校验的是
#    从未生成过的 bundle-manifest.json，validate 永远红、且掩盖「没生成」这个事实）
echo "[build] Generating manifest..."
python3 - "${BUILD_ENV}" "${OUT_DIR}/bundle-manifest.json" "${BUNDLE_VERSION}" "${BUILD_TIMESTAMP}" "${BUILDER_SHA}" "${REF_COMPONENTS}" "${CORPUS_MANIFEST}" "${WENSHU_MANIFEST}" "${WENSHU_RECORD}" <<'PYEOF' || exit 1
import json, re, sys

env_path, out_path, version, ts, sha, ref_components, corpus_manifest, wenshu_manifest, wenshu_record = sys.argv[1:10]
env = {}
for line in open(env_path, encoding="utf-8"):
    line = line.strip()
    if not line or line.startswith("#") or "=" not in line:
        continue
    key, value = line.split("=", 1)
    env[key.strip()] = value.strip()

components, seen = [], set()
for key, image in env.items():
    if not key.endswith("_IMAGE") or not image:
        continue
    name = key[: -len("_IMAGE")]
    digest = env.get(name + "_DIGEST", "")
    if not re.fullmatch(r"sha256:[0-9a-f]{64}", digest):
        print(f"[build][FAIL] {name}_DIGEST 缺失或非法（构建机须用 crane digest 解析后写入）: {digest!r}", file=sys.stderr)
        sys.exit(1)
    if name in seen:
        continue
    seen.add(name)
    components.append({"name": name, "image": image, "digest": digest, "role": "core"})

if not components:
    print("[build][FAIL] bundle-build.env 未解析出任何 *_IMAGE/_DIGEST 组件", file=sys.stderr)
    sys.exit(1)

manifest = {
    "bundle_version": version,
    "build_timestamp": ts,
    "builder_version": f"fd-lex-bundle-builder@{sha}",
    "components": components,
    "data_packages": {
        "reference": {
            "included": True,
            "components": [item for item in ref_components.split(",") if item],
            "sha256_manifest": "data/reference/sha256-manifest.json",
        },
        "corpus": {
            "included": bool(corpus_manifest),
            "sha256_manifest": corpus_manifest,
        },
        "wenshu": {
            "included": bool(wenshu_manifest),
            "legal_review_record": wenshu_record,
            "sha256_manifest": wenshu_manifest,
        },
    },
    "capabilities": {"public": [], "private": [], "host_deltas": {}},
    "host_deltas": {"cloud": [], "onprem": []},
    "provenance": {
        # 旧口径硬编码空数组：构建出的 bundle 一条来源仓都没有，却过自家校验
        # （validate-manifest 现已拒绝空 source_repos，round 30）。按 design §2 填三条；
        # fd-lex 用本次构建提交号，另两条仓的提交号由构建环境在 bundle-build.env 里
        # 给 FD_LEGAL_SEARCH_MCP_SHA / LAW_BENCH_SHA（缺省 TBD，与 sample 同口径，待回填）。
        "source_repos": [
            {
                "name": "fd-lex",
                "url": "https://gitee.com/FindDataTechnology/fd-lex",
                "commit": sha,
            },
            {
                "name": "fd-legal-search-mcp",
                "url": "https://gitee.com/FindDataTechnology/fd-legal-search-mcp",
                "commit": env.get("FD_LEGAL_SEARCH_MCP_SHA", "") or "TBD",
            },
            {
                "name": "law-bench",
                "url": "https://github.com/FindDataTechnology/law-bench",
                "commit": env.get("LAW_BENCH_SHA", "") or "TBD",
            },
        ],
        "build_command": f"./scripts/build-bundle.sh {version}",
        "builder_sha": sha,
    },
}
with open(out_path, "w", encoding="utf-8") as handle:
    json.dump(manifest, handle, ensure_ascii=False, indent=2)
print(f"[build] manifest: {len(components)} components")
PYEOF

echo "[build] Validating manifest..."
python3 "${SCRIPT_DIR}/validate-manifest.py" "${OUT_DIR}/bundle-manifest.json" || exit 1

# 8. 打包 + provenance
# 打包/哈希失败必须停：旧口径不查 `tar` 退出码，失败后照样打印 Done；`sha256sum`
# 在 stock macOS 不存在（只有 shasum -a 256），输出空文件也 exit 0。
if ! tar -czf "${OUT_DIR}.tar.gz" -C "${OUT_DIR}" .; then
    echo "[build][FAIL] 打包失败: ${OUT_DIR}.tar.gz 未产出或损坏" >&2
    exit 1
fi
if command -v sha256sum >/dev/null 2>&1; then
    bundle_sha="$(sha256sum "${OUT_DIR}.tar.gz" | cut -d' ' -f1)"
else
    bundle_sha="$(shasum -a 256 "${OUT_DIR}.tar.gz" | cut -d' ' -f1)"
fi
if [[ ! "${bundle_sha}" =~ ^[0-9a-f]{64}$ ]]; then
    echo "[build][FAIL] 无法计算 bundle sha256（得到 ${bundle_sha:-<空>}）" >&2
    exit 1
fi
printf '%s\n' "${bundle_sha}" > "${OUT_DIR}/bundle.sha256"
[[ -f "${OUT_DIR}.tar.gz" ]] || { echo "[build][FAIL] 打包产物缺失" >&2; exit 1; }
echo "[build] Done: ${OUT_DIR}.tar.gz (built ${BUILD_TIMESTAMP} by ${BUILDER_SHA})"
