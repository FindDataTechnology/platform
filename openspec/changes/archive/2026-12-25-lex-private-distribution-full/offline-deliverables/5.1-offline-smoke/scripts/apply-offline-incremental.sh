#!/usr/bin/env bash
# 离线增量包应用脚本。
# 用法: ./apply-offline-incremental.sh <incremental_package_dir> [--check-only]
# 退出码: 0=校验通过(且已应用，check-only 时仅校验)  1=完整性校验失败/应用失败
#         2=BLOCKED_ENV(缺 jq / 无 DB / psql / parquet 导入器)
#
# 纪律：不伪造导入。缺能力时退出 2，绝不把「echo 了一下」当成数据已入库。
set -uo pipefail

PKG_DIR="${1:-}"
CHECK_ONLY=false
[[ "${2:-}" == "--check-only" ]] && CHECK_ONLY=true

if [[ -z "${PKG_DIR}" || ! -d "${PKG_DIR}" ]]; then
    echo "Usage: $0 <incremental_package_dir> [--check-only]" >&2; exit 1
fi
MANIFEST="${PKG_DIR}/manifest.json"
if [[ ! -f "${MANIFEST}" ]]; then
    echo "[incremental][ERROR] 缺 manifest.json"; echo "校验失败"; exit 1
fi

# jq 是读 manifest 的唯一依赖；缺了不能把空值当校验失败，也不能继续。
if ! command -v jq >/dev/null 2>&1; then
    echo "[incremental][BLOCKED_ENV] 缺 jq，无法读取 manifest.json。" >&2
    echo "[incremental] 解除条件: 安装 jq 后重跑（或改用打包器自带清单解析）。" >&2
    exit 2
fi

EXPECTED_SHA="$(jq -r '.sha256 // empty' "${MANIFEST}")"
VERSION="$(jq -r '.version // empty' "${MANIFEST}")"
if [[ -z "${EXPECTED_SHA}" || -z "${VERSION}" ]]; then
    echo "[incremental][ERROR] manifest.json 缺 sha256 或 version"; echo "校验失败"; exit 1
fi
if [[ ! "${VERSION}" =~ ^[A-Za-z0-9._-]+$ ]]; then
    echo "[incremental][ERROR] version 含非法字符（只允许字母数字._-）: ${VERSION}" >&2
    echo "校验失败"; exit 1
fi

# 可移植哈希: Linux sha256sum / macOS shasum -a 256
hash_one() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1"; else shasum -a 256 "$1"; fi; }
hash_stream() { if command -v sha256sum >/dev/null 2>&1; then sha256sum; else shasum -a 256; fi; }

# 哈希工具缺失是环境问题（BLOCKED_ENV 2），不是「篡改」（校验失败 1）：
# 旧口径缺哈希工具时聚合结果为空串，脚本打「无法计算文件哈希」exit 1，冒烟器 SMK-12
# 把 exit 1 记成「坏包拒绝 PASS」——对好包同样成立，该判据在缺工具环境里不可能红。
if ! command -v sha256sum >/dev/null 2>&1 && ! command -v shasum >/dev/null 2>&1; then
    echo "[incremental][BLOCKED_ENV] 缺 sha256sum/shasum：无法做完整性校验，未把「算不出哈希」当成篡改。" >&2
    echo "[incremental] 解除条件: 安装 coreutils（sha256sum）或 perl 自带 shasum 后重跑。" >&2
    exit 2
fi

# 空包不得通过：只有 manifest.json 的包，聚合哈希是「空输入」的哈希，
# 任何人手写 sha256=e3b0c442… 都能盖绿章（实测旧口径 exit 0）。
PAYLOAD_COUNT="$(find "${PKG_DIR}" -type f \( -name '*.sql' -o -name '*.json' -o -name '*.parquet' \) \
    ! -name manifest.json | wc -l | tr -d ' ')"
if [[ "${PAYLOAD_COUNT}" -eq 0 ]]; then
    echo "[incremental][ERROR] 包内无数据文件（只有 manifest.json），不是有效增量包"
    echo "校验失败"
    exit 1
fi

# parquet 导入器不在本脚本能力内：无论 --check-only 与否都先判，缺即 BLOCKED。
# （旧口径把这项放在 check-only 早退之后，--check-only 对含 parquet 的包报「校验通过」exit 0。）
# 检测用 find 扫全包：旧口径只 compgen data/*.parquet 与根 *.parquet，嵌套子目录
# （如 data/part-1/x.parquet）被聚合哈希计入却绕过检查——--check-only exit 0，
# 正式 apply 记版本却从未导入该文件（实测）。
PARQUET_COUNT="$(find "${PKG_DIR}" -type f -name '*.parquet' | wc -l | tr -d ' ')"
if [[ "${PARQUET_COUNT}" != "0" ]]; then
    echo "[incremental][BLOCKED_ENV] 包内含 parquet，但本脚本没有 parquet 导入器；拒绝只做 echo 的假导入。" >&2
    echo "[incremental] 解除条件: 提供 parquet→COPY 导入器（或把数据改为 CSV）后重跑；本次未写入任何数据。" >&2
    exit 2
fi

# 聚合校验和: 包内数据文件排序后逐个取哈希，再对哈希清单二次哈希。
# 只取哈希字段用纯 bash 参数展开（`${line%% *}`），不依赖 awk：旧口径两条
# `awk '{print $1}'` 在最小 PATH（无 awk）下返回空串，好包被判「篡改」exit 1。
HASH_LIST=""
while IFS= read -r f; do
    line="$(hash_one "$f")" || { HASH_LIST=""; break; }
    HASH_LIST="${HASH_LIST}${line%% *}"$'\n'
done < <(find "${PKG_DIR}" -type f \( -name '*.sql' -o -name '*.json' -o -name '*.parquet' \) \
    ! -name manifest.json | sort)

if [[ -z "${HASH_LIST}" ]]; then
    echo "[incremental][BLOCKED_ENV] 逐文件哈希失败（读到 0 个文件或哈希工具异常），未把空清单当成篡改。" >&2
    echo "[incremental] 解除条件: 确认包内数据文件可读、sha256sum/shasum 可用后重跑。" >&2
    exit 2
fi
ACTUAL_SHA="$(printf '%s' "${HASH_LIST}" | hash_stream)" || ACTUAL_SHA=""
ACTUAL_SHA="${ACTUAL_SHA%% *}"
if [[ -z "${ACTUAL_SHA}" ]]; then
    echo "[incremental][BLOCKED_ENV] 聚合哈希失败，未把空哈希当成篡改。" >&2
    exit 2
fi

if [[ "${EXPECTED_SHA}" != "${ACTUAL_SHA}" ]]; then
    echo "[incremental][ERROR] 完整性校验失败: 期望 ${EXPECTED_SHA} 实际 ${ACTUAL_SHA}"
    echo "校验失败"
    exit 1
fi
echo "[incremental] 完整性校验通过 (version=${VERSION})"

if [[ "${CHECK_ONLY}" == true ]]; then
    echo "[incremental] --check-only：不导入，退出 0"
    exit 0
fi

# ---- 应用前置：缺任何一项都 BLOCKED，且在任何写操作之前退出 ----
if ! command -v psql >/dev/null 2>&1 || [[ -z "${FD_OPEN_DATA_MCP_DATABASE_URL:-}" ]]; then
    echo "[incremental][BLOCKED_ENV] 无 psql 或 FD_OPEN_DATA_MCP_DATABASE_URL，未执行 SQL/parquet 入库。" >&2
    echo "[incremental] 解除条件: 隔离环境内 PG 可达且 psql 可用后重跑；坏包拒绝逻辑已在本脚本验证。" >&2
    exit 2
fi

# ---- 应用（失败即停，不记录版本）----
# 没有 migrations/*.sql 就没有可应用的数据：旧口径跳过循环直接写版本行，
# 把「sql/ 放错目录」的包报成「已应用」（实测 exit 0，psql 只收到版本 INSERT）。
if ! compgen -G "${PKG_DIR}/migrations/*.sql" >/dev/null; then
    echo "[incremental][ERROR] 包内无 migrations/*.sql，无可应用数据；未记录版本 ${VERSION}" >&2
    echo "应用失败"
    exit 1
fi
for sql in "${PKG_DIR}"/migrations/*.sql; do
    [[ -f "${sql}" ]] || continue
    echo "[incremental] 应用迁移: $(basename "${sql}")"
    if ! psql "${FD_OPEN_DATA_MCP_DATABASE_URL}" -v ON_ERROR_STOP=1 -f "${sql}"; then
        echo "[incremental][ERROR] 迁移失败: $(basename "${sql}")；未记录版本 ${VERSION}" >&2
        exit 1
    fi
done

if ! psql "${FD_OPEN_DATA_MCP_DATABASE_URL}" -v ON_ERROR_STOP=1 -c \
  "INSERT INTO incremental_versions (version, applied_at, package_sha256)
   VALUES ('${VERSION}', NOW(), '${ACTUAL_SHA}')
   ON CONFLICT (version) DO UPDATE SET applied_at=NOW(), package_sha256='${ACTUAL_SHA}';"; then
    echo "[incremental][ERROR] 写版本记录失败；包内容可能已部分应用，需人工核对。" >&2
    exit 1
fi
echo "[incremental] 增量包 ${VERSION} 已应用"
