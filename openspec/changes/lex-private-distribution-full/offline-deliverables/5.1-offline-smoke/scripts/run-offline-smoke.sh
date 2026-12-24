#!/usr/bin/env bash
# 隔离环境整机冒烟运行脚本。
# 用法: ./run-offline-smoke.sh [bundle_dir] [--report-out FILE] [--bad-package DIR]
# 口径: 端点不可达记 BLOCKED（不记 FAIL/PASS）；可达但缺 provenance 记 FAIL；齐全记 PASS。
# 坏包拒绝只有真拿 --bad-package 跑过才记 PASS，没跑过一律 BLOCKED。
set -uo pipefail

BUNDLE_DIR=""
REPORT_OUT="reports/5.1-offline-smoke.md"
BAD_PACKAGE=""
# 选项缺值必须立刻报用法错误 exit 2：旧口径 `${2:-}` 后直接 `shift 2`，只剩一个参数时
# shift 失败不移动位置 → 原地死循环（`timeout 2 ... --report-out` rc=124，实测，round 30）。
need_value() { # $1=选项名 $2=$# $3=${2:-}
    if [[ "$2" -lt 2 || -z "$3" ]]; then
        echo "[smoke] Missing value for $1" >&2
        echo "[smoke] 用法: ./run-offline-smoke.sh [bundle_dir] [--report-out FILE] [--bad-package DIR]" >&2
        exit 2
    fi
}
while [[ $# -gt 0 ]]; do
    case "$1" in
        --report-out) need_value "$1" $# "${2:-}"; REPORT_OUT="$2"; shift 2 ;;
        --bad-package) need_value "$1" $# "${2:-}"; BAD_PACKAGE="$2"; shift 2 ;;
        -*) echo "Unknown option: $1" >&2; exit 1 ;;
        *) BUNDLE_DIR="$1"; shift ;;
    esac
done

if ! command -v jq >/dev/null 2>&1; then
    echo "[smoke][BLOCKED_ENV] 缺 jq：所有工具返回的 provenance 判定都依赖它，缺了会把探测结果误判成 FAIL。" >&2
    echo "[smoke] 解除条件: 在冒烟机安装 jq 后重跑。" >&2
    exit 2
fi

# 外网可达性探针的目标可覆盖：默认百度，验收/回归可指向不可达地址以稳定拿到「离线」分支。
OFFLINE_PROBE_URL="${OFFLINE_PROBE_URL:-https://www.baidu.com}"
MCP_URL="${MCP_URL:-http://localhost:8080}"
API_URL="${API_URL:-http://localhost:8081}"
SUP_URL="${SUP_URL:-http://localhost:8083}"

RESULTS=()   # id|name|status|note
add() { RESULTS+=("$1|$2|$3|$4"); }

# provenance 三件套必须是**非空字符串**：jq 把空串当真值，`.source and ...` 对
# {"source":"","stable_id":"","as_of":""} 照样 exit 0（实测记 PASS）。
PROV_JQ='(.source | type == "string" and length > 0) and (.stable_id | type == "string" and length > 0) and (.as_of | type == "string" and length > 0)'

# 探测一个 MCP 工具；$1=tool $2=json payload
probe_tool() {
    local tool="$1" payload="$2" body
    body="$(curl -s -X POST "${MCP_URL}/tools/${tool}" -H 'Content-Type: application/json' \
        -d "${payload}" --max-time 5 2>/dev/null)" || { echo "BLOCKED"; return; }
    if [[ -z "${body}" ]]; then echo "BLOCKED"; return; fi
    if echo "${body}" | jq -e "${PROV_JQ}" >/dev/null 2>&1; then
        echo "PASS"
    else
        echo "FAIL"
    fi
}

note_probe() { # $1 id $2 name $3 tool $4 payload
    local st; st="$(probe_tool "$3" "$4")"
    local note=""
    [[ "${st}" == "BLOCKED" ]] && note="MCP 端点不可达/无 bundle，未实测"
    [[ "${st}" == "FAIL" ]] && note="可达但缺 provenance 三件套"
    add "$1" "$2" "${st}" "${note}"
}

echo "=== 隔离环境整机冒烟 ==="
echo "Bundle: ${BUNDLE_DIR:-<未给>}  时间: $(date -u)"

# 离线前置检查：外网可达则告警（不冒充离线）
if curl -s --max-time 5 "${OFFLINE_PROBE_URL}" >/dev/null 2>&1; then
    echo "[WARN] 外网可达，当前环境并非离线；以下结果不得记为离线通过。"
    add "SMK-19" "无外网依赖" "FAIL" "探测到外网可达，环境非隔离"
else
    add "SMK-19" "无外网依赖" "BLOCKED" "无 bundle/隔离环境，未做出站连接核查"
fi

# ---- 核心功能 ----
note_probe "SMK-01" "法条检索" "law_search" '{"query":"民法典 第1条","limit":3}'
LAW_ID="$(curl -s -X POST "${MCP_URL}/tools/law_search" -H 'Content-Type: application/json' -d '{"query":"民法典","limit":1}' --max-time 5 2>/dev/null | jq -r '.results[0].stable_id // empty')"
if [[ -n "${LAW_ID}" ]]; then
    note_probe "SMK-02" "法条读取" "law_read" "{\"stable_id\":\"${LAW_ID}\"}"
else
    add "SMK-02" "法条读取" "BLOCKED" "无可用 stable_id（端点不可达）"
fi
note_probe "SMK-03" "类案检索" "guide_cases_search" '{"query":"劳动合同 解除","limit":3}'
note_probe "SMK-04" "指导案例检索" "wenshu_search" '{"query":"指导案例 合同","limit":3}'
note_probe "SMK-05" "法条引用解析" "law_reference" '{"text":"根据《民法典》第一条","limit":5}'
note_probe "SMK-06" "语义检索(本地embedding)" "law_semantic_search" '{"query":"合同违约责任","limit":5}'

# 合同生成/评审走 lawbench-api
gen_body="$(curl -s -X POST "${API_URL}/api/contract/generate" -H 'Content-Type: application/json' \
    -d '{"template":"employment","params":{"employer":"测试","employee":"张三"}}' --max-time 5 2>/dev/null)"
if [[ -z "${gen_body}" ]]; then add "SMK-07" "合同生成" "BLOCKED" "lawbench-api 不可达";
elif echo "${gen_body}" | jq -e "${PROV_JQ}" >/dev/null 2>&1; then add "SMK-07" "合同生成" "PASS" "";
else add "SMK-07" "合同生成" "FAIL" "缺 provenance"; fi

rev_body="$(curl -s -X POST "${API_URL}/api/contract/review" -H 'Content-Type: application/json' \
    -d '{"contract_text":"甲乙双方约定","focus":["违约责任"]}' --max-time 5 2>/dev/null)"
if [[ -z "${rev_body}" ]]; then add "SMK-08" "合同评审" "BLOCKED" "lawbench-api 不可达";
elif echo "${rev_body}" | jq -e "${PROV_JQ}" >/dev/null 2>&1; then add "SMK-08" "合同评审" "PASS" "";
else add "SMK-08" "合同评审" "FAIL" "缺 provenance"; fi

# 非空 body 不等于工具可用：404/错误页也是非空。要求 2xx 且 body 是 JSON object
# （旧口径任何非空 body 都记 PASS，实测 file:// 的 "not found" 页面判 PASS）。
rub_raw="$(curl -s -X POST "${SUP_URL}/tools/rubric_manage" -H 'Content-Type: application/json' \
    -d '{"action":"list"}' --max-time 5 -w '\n%{http_code}' 2>/dev/null)"
rub_code="${rub_raw##*$'\n'}"
rub="${rub_raw%$'\n'*}"
# curl -w 在连接失败时仍会写出 "000"，raw 非空不等于端点可达。判「不可达」的充分条件
# 是状态码 000 **且没有 body**（连接直接失败）；有 body 说明拿到了响应，仍需按
# 2xx+JSON object 判 PASS/FAIL——file:// 错误页正是 000 + 非空 body。
if [[ -z "${rub_raw}" ]] || { [[ "${rub_code}" == "000" ]] && [[ -z "${rub}" ]]; }; then
    add "SMK-09" "LawBench 私有面工具" "BLOCKED" "supervisor 不可达"
elif [[ "${rub_code}" =~ ^2 ]] && printf '%s' "${rub}" | jq -e 'type == "object"' >/dev/null 2>&1; then
    add "SMK-09" "LawBench 私有面工具" "PASS" "HTTP ${rub_code}"
else
    add "SMK-09" "LawBench 私有面工具" "FAIL" "HTTP ${rub_code} 或非 JSON 响应: $(printf '%s' "${rub}" | head -c 80)"
fi

# ---- 数据通道 ----
if [[ -n "${BUNDLE_DIR}" && -d "${BUNDLE_DIR}" ]]; then
    add "SMK-10" "离线增量包导入" "BLOCKED" "待隔离环境 PG 可达后跑 apply-offline-incremental.sh"
else
    add "SMK-10" "离线增量包导入" "BLOCKED" "无 bundle；脚本级完整性校验已在 5.1 样本验证"
fi
add "SMK-11" "离线整包通道" "BLOCKED" "依赖 3.1 一键安装实测，当前无 docker daemon/隔离环境"
if [[ -n "${BAD_PACKAGE}" ]]; then
    if [[ ! -d "${BAD_PACKAGE}" ]]; then
        add "SMK-12" "坏包拒绝" "BLOCKED" "--bad-package 目录不存在: ${BAD_PACKAGE}"
    else
        bash "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/apply-offline-incremental.sh" \
            "${BAD_PACKAGE}" --check-only >/tmp/smk12-badpkg.log 2>&1
        rc=$?
        if [[ ${rc} -eq 1 ]]; then
            add "SMK-12" "坏包拒绝" "PASS" "篡改包完整性校验失败 exit1（/tmp/smk12-badpkg.log）"
        elif [[ ${rc} -eq 0 ]]; then
            add "SMK-12" "坏包拒绝" "FAIL" "篡改包被当成好包（exit0）"
        else
            add "SMK-12" "坏包拒绝" "BLOCKED" "校验脚本退出 ${rc}（环境问题，不是拒绝证明）"
        fi
    fi
else
    add "SMK-12" "坏包拒绝" "BLOCKED" "未提供 --bad-package；本轮没有可记的拒绝证据"
fi

# ---- 基础设施（无编排 daemon → BLOCKED）----
if ! command -v docker >/dev/null 2>&1; then
    add "SMK-13" "PostgreSQL" "BLOCKED" "无 docker/daemon，未连接 PG"
    add "SMK-14" "Qdrant" "BLOCKED" "未在隔离 bundle 内探测 /health"
    add "SMK-15" "MinIO" "BLOCKED" "非生产集群现无 MinIO 实例，bundle 内未实测"
    add "SMK-16" "Redis" "BLOCKED" "无 docker/daemon，未 PING"
    add "SMK-17" "服务健康检查" "BLOCKED" "无编排器 ps 输出"
    add "SMK-18" "监控采集" "BLOCKED" "Prometheus targets 未采集"
else
    add "SMK-13" "PostgreSQL" "BLOCKED" "待 bundle 启动后 pg_isready"
    add "SMK-14" "Qdrant" "BLOCKED" "待 bundle 启动后 /health"
    add "SMK-15" "MinIO" "BLOCKED" "待 bundle 启动后 health/live"
    add "SMK-16" "Redis" "BLOCKED" "待 bundle 启动后 PING"
    add "SMK-17" "服务健康检查" "BLOCKED" "待 bundle 启动后 ps"
    add "SMK-18" "监控采集" "BLOCKED" "待 Prometheus 上线"
fi

# ---- 安全隔离 ----
# SMK-20/21 由守卫/清单静态检查；若给了 compose 文件则实跑
COMPOSE_FILE="${BUNDLE_DIR:-}/docker-compose.yaml"
if [[ -f "${COMPOSE_FILE}" ]]; then
    # 先把命中行抓出来再过滤豁免项：grep -q 不产生输出，接 grep -v 会永远判「无明文」。
    # 口径是 compose + .env（design §安全与隔离验证 SMK-20）：只扫 compose 时
    # .env 里的明文密钥漏判（实测）。
    # 只取正则命中的片段（-o），不要 grep -v 整行：同一行既有明文密钥又有
    # OTHER_PASSWORD_FILE 引用时，旧口径整行被豁免过滤掉，真密钥盖绿（实测）。
    # 值只要求「冒号后有非空白、非占位、非注释的字面量」：旧口径只认 8 个以上 ASCII
    # 字符，`POSTGRES_PASSWORD: 你好Pass123`（首字符非 ASCII）整条漏判为「无明文密钥」
    # （实测）。与 ci-guards.sh 同口径，首字符排除 $ { 防模板占位误报。
    # 不区分大小写：design §安全与隔离（SMK-20）的 grep 本就是 `(password|secret|key)`，
    # 旧口径只认大写——`password: hunter2` / `secret: x` 在 compose 与 .env 里都漏判（实测 PASS）。
    # 键名按 design 的 `(password|secret|key)` 语义补全：旧口径只有 API_KEY / TOKEN 两种
    # 具体写法，`SECRET_KEY: abc` / `PRIVATE_KEY: abc` / `apikey: abc` 全部漏判（实测 PASS）。
    # 值首字符排除空格/引号/#/$/{：`POSTGRES_PASSWORD: "quoted pass 2026"` 的引号由
    # `["']?` 吃掉后再判首字面量，仍能命中；`${VAR}` / `{{VAR}}` 占位不会误报。
    # CRLF 文件先去 `\r`：否则 `PASSWORD: l\r` 的片段带上回车、判定被带偏。
    secret_hits="$(for f in "${COMPOSE_FILE}" "${BUNDLE_DIR}/.env" "${BUNDLE_DIR}/compose/.env"; do
            [[ -f "${f}" ]] && tr -d '\r' < "${f}"
        done 2>/dev/null \
        | grep -hoiE "['\"]?([A-Za-z0-9_]*PASSWORD|[A-Za-z0-9_]*SECRET|[A-Za-z0-9_]*TOKEN|[A-Za-z0-9_]*KEY)['\"]?[[:space:]]*[=:][[:space:]]*['\"]?[^[:space:]'\"#\$\\{]" \
        | grep -viE "_FILE|secretKeyRef|valueFrom|[=:][[:space:]]*['\"]?\\{" || true)"
    if [[ -n "${secret_hits}" ]]; then
        add "SMK-20" "密钥不硬编码" "FAIL" "compose/.env 存在明文密钥: $(echo "${secret_hits}" | head -3 | tr '\n' ';')"
    else add "SMK-20" "密钥不硬编码" "PASS" "compose/.env 无明文密钥"; fi
    # 只数 `@sha256:` 出现次数会把 `@sha256:zzz` 也当已锁（实测 12 个垃圾 digest 判 PASS）。
    # 锁定 = 合法 sha256:64hex；非法 digest 单列出来指名。
    # 只数 image: 行上的 digest：旧口径 `grep -oE '@sha256:64hex' 全文` 把注释里的
    # 12 个示例 digest 也算成「已锁」，一份 `services: {}` + 12 行注释的 compose
    # 判 `PASS | 12 个 digest`（实测）。判据要落在真正会拉起的镜像上。
    # 镜像清单按 compose 文本抽，而不是 `grep '^\s*image:'`：flow 风格
    # （`db: {image: "svc:latest"}`）的 image 不在行首，旧口径一条都看不到——
    # 11 个已锁镜像 + 1 个 flow 风格 `:latest` 实测判 `PASS | 11 个 digest`。
    # `tr '{},'` 把 flow 分隔符展开成行，剥掉行尾注释（注释里的示例镜像不算）。
    # `{{VAR}}` 占位先换哨兵再展开 flow：否则 `"{{IMAGE}}@{{DIGEST}}"` 被拆成空 token
    # 而丢失，SMK-21 会对未渲染模板误判「未锁」或漏掉整条镜像。
    # 键名带引号/空格（`"image": ...` / `image : ...`）同样是合法 YAML；旧口径只认
    # 紧贴的裸 `image:`，这两条实测抽不到，SMK-21 对未锁镜像报 PASS（与 3.1 守卫同洞）。
    IMAGE_KEY_SED='s/^[[:space:]]*["'"'"']?image["'"'"']?[[:space:]]*:/__IMAGE_KEY__/; s/([{,[:space:]])["'"'"']?image["'"'"']?[[:space:]]*:/\1__IMAGE_KEY__/g'
    IMAGE_LINES="$(tr -d '\r' < "${COMPOSE_FILE}" 2>/dev/null \
        | sed -E 's/[[:space:]]+#.*$//; s/\{\{/__LBRACE2__/g; s/\}\}/__RBRACE2__/g' \
        | sed -E "${IMAGE_KEY_SED}" \
        | tr '{},' '\n\n\n' \
        | grep -oE '(^|[[:space:]])__IMAGE_KEY__[[:space:]]*[^[:space:]]+' \
        | sed -E 's/^[[:space:]]*__IMAGE_KEY__[[:space:]]*//; s/^"//; s/"$//; s/^'"'"'//; s/'"'"'$//; s/__LBRACE2__/{{/g; s/__RBRACE2__/}}/g' \
        | grep -v '^$' || true)"
    N_DIGEST="$(printf '%s\n' "${IMAGE_LINES}" | grep -oE '@sha256:[0-9a-f]{64}' | wc -l | tr -d ' ')"
    # 只数「合法 digest 的个数」会把浮动 tag 混过去：10 个已锁镜像 + 1 个 `:latest`
    # 旧口径判 `PASS | 10 个 digest`（实测），未锁的那个从未被看。inventory 口径：
    # 每条 image: 行都必须带合法 `@sha256:64hex` 才算锁定。
    # 空行先剔掉：IMAGE_LINES 为空时 `printf '%s\n' ""` 会输出一个空行，旧口径
    # `grep -vE` 把它当成「未锁镜像」，报告写成 `未锁 digest 的镜像:  `，永远走不到
    # 下面独立的「未从 compose 抽到任何 image」空 inventory 分支（实测）。
    UNLOCKED_IMAGES="$(printf '%s\n' "${IMAGE_LINES}" \
        | grep -v '^$' \
        | grep -vE '^[^[:space:]]+@sha256:[0-9a-f]{64}$' | head -3 | tr '\n' ' ' || true)"
    BAD_DIGEST="$(printf '%s\n' "${IMAGE_LINES}" 2>/dev/null \
        | grep -oE "@sha256:[^[:space:]\"']*" 2>/dev/null \
        | grep -vE '^@sha256:[0-9a-f]{64}$' | head -3 | tr '\n' ' ' || true)"
    if [[ -n "${BAD_DIGEST}" ]]; then
        add "SMK-21" "镜像 digest 锁定" "FAIL" "非法 digest: ${BAD_DIGEST}"
    elif [[ -n "${UNLOCKED_IMAGES}" ]]; then
        add "SMK-21" "镜像 digest 锁定" "FAIL" "未锁 digest 的镜像: ${UNLOCKED_IMAGES}"
    elif [[ "${N_DIGEST}" -eq 0 ]]; then
        # 一条 image 都没抽到 ≠ 12 个镜像都已锁：空 inventory 是「没有证据」。
        # 旧口径 `0 -ge 10` 为假 → FAIL `digest 数量 0 < 10`，措辞把「没读到
        # compose 结构」说成「镜像没锁」；单独判 FAIL 并指名空清单。
        add "SMK-21" "镜像 digest 锁定" "FAIL" "未从 compose 抽到任何 image，无法证明镜像已锁"
    else
        # 不再要求 ≥10：拓扑可能有 12 个组件，但验收判据是「每条镜像都锁」，
        # 固定下限会把 1 个真正已锁的服务判红（实测 1 条合法 digest 判 FAIL
        # `digest 数量 1 < 10`），是判据在真实数据上触发错方向。
        add "SMK-21" "镜像 digest 锁定" "PASS" "${N_DIGEST} 个镜像均锁 digest"
    fi
else
    add "SMK-20" "密钥不硬编码" "BLOCKED" "无 compose 文件；守卫脚本已覆盖该规则"
    add "SMK-21" "镜像 digest 锁定" "BLOCKED" "无 compose 文件；占位镜像待构建期解析"
fi
add "SMK-22" "provenance 三件套抽样" "BLOCKED" "依赖核心工具可达后抽样 10 次"

# ---- 汇总 ----
# 纯 bash 计数，不用 awk：旧口径六处 `awk -F'|'` 在最小 PATH（无 awk）下全部返回空串，
# 四个计数分支全不命中，报告写 `core= chan= infra= sec=`、`FAIL= BLOCKED=`（空串），
# 判定落 exit 0——BLOCKED/FAIL 被当成全绿（实测，见 notes/23.0-*）。
# 口径同 0.3 的 count_status：逐行按 `|` 切出 id|status，再做 id 前缀匹配。
# 计数结果必须是十进制数字；拿不到就 BLOCKED_ENV exit 2，绝不让空串流进 -gt 判成假。
count_status() { # $1=id 正则 $2=status
    local c=0 line id rest status
    for line in "${RESULTS[@]+"${RESULTS[@]}"}"; do
        [[ -z "${line}" ]] && continue
        id="${line%%|*}"
        rest="${line#*|}"          # 去掉 id：name|status|note
        rest="${rest#*|}"          # 去掉 name：status|note
        status="${rest%%|*}"
        [[ "${id}" =~ $1 && "${status}" == "$2" ]] && c=$((c + 1))
    done
    echo "${c}"
}
is_count() { [[ "${1}" =~ ^[0-9]+$ ]]; }
CORE_PASS="$(count_status '^SMK-0[1-9]$' PASS)"
CHAN_PASS="$(count_status '^SMK-1[0-2]$' PASS)"
INFRA_PASS="$(count_status '^SMK-1[3-8]$' PASS)"
SEC_PASS="$(count_status '^SMK-(19|20|21|22)$' PASS)"
FAIL_COUNT="$(count_status '.' FAIL)"
BLOCKED_COUNT="$(count_status '.' BLOCKED)"
PASS_COUNT=$((CORE_PASS + CHAN_PASS + INFRA_PASS + SEC_PASS))
for _n in "${CORE_PASS}" "${CHAN_PASS}" "${INFRA_PASS}" "${SEC_PASS}" \
          "${FAIL_COUNT}" "${BLOCKED_COUNT}" "${PASS_COUNT}"; do
    if ! is_count "${_n}"; then
        echo "[smoke][BLOCKED_ENV] 汇总计数不可用（结果集未生成计数: '${_n}'），不能把空判定当成全绿。" >&2
        echo "[smoke] 解除条件: 修好 RESULTS 收集后重跑；本次不写报告、不退出 0。" >&2
        exit 2
    fi
done

# mkdir 只做 best-effort：dirname 不可用时不该先硬失败（最小 PATH 下实测），
# 写不写得进去由下面的重定向结果判定，那才是真正的判事点。
mkdir -p "$(dirname "${REPORT_OUT}")" 2>/dev/null || true
{
  echo "# 隔离环境整机冒烟报告"
  echo ""
  echo "**Bundle 版本**: ${BUNDLE_DIR:-未提供}  **时间**: $(date -u +"%Y-%m-%d %H:%M:%S UTC")"
  echo ""
  echo "## 执行摘要"
  echo "- 核心功能: ${CORE_PASS}/9"
  echo "- 数据通道: ${CHAN_PASS}/3"
  echo "- 基础设施: ${INFRA_PASS}/6"
  echo "- 安全隔离: ${SEC_PASS}/4"
  echo ""
  echo "| 编号 | 功能 | 状态 | 备注 |"
  echo "|---|---|---|---|"
  for r in "${RESULTS[@]}"; do IFS='|' read -r id name status note <<<"$r"; echo "| ${id} | ${name} | ${status} | ${note} |"; done
} > "${REPORT_OUT}" 2>/dev/null || {
    # 写不出报告不得再打「[DONE] 报告: …」成功行：旧口径只打印一行 bash IO 错误，
    # 仍照打报告与判定，写失败被读成判定完成（实测）。
    echo "[smoke][BLOCKED_ENV] 报告写入失败：${REPORT_OUT}" >&2
    echo "[smoke] 解除条件: 提供可写的 --report-out 路径后重跑；本次判定不作数。" >&2
    exit 2
}
if [[ ! -s "${REPORT_OUT}" ]]; then
    echo "[smoke][BLOCKED_ENV] 报告写入失败：${REPORT_OUT} 为空（不冒充判定完成）" >&2
    exit 2
fi

echo "[DONE] 报告: ${REPORT_OUT} (core=${CORE_PASS} chan=${CHAN_PASS} infra=${INFRA_PASS} sec=${SEC_PASS})"

# 退出码（设计文档「有失败返回 1」；旧口径恒 exit 0，报告里的 FAIL 在 CI 里判不红）：
#   1 = 报告有 FAIL（产品/配置真缺陷）  2 = 无 FAIL 但有 BLOCKED（未实测，不是通过）
#   0 = 全 PASS
echo "[DONE] 判定: PASS=${PASS_COUNT} FAIL=${FAIL_COUNT} BLOCKED=${BLOCKED_COUNT}"
if [[ ${FAIL_COUNT} -gt 0 ]]; then
    exit 1
fi
if [[ ${BLOCKED_COUNT} -gt 0 ]]; then
    exit 2
fi
exit 0
