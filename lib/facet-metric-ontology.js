// ── Facet metric ontology v1 (openspec: facet-metrics-ontology) ─────────────
//
// Single machine-readable source of truth for every metric Facet observes or
// declares: layer (L0–L4), owning entity, collector, unit, polarity, formula
// and source. Collectors are checked against this ontology so a metric cannot
// silently appear (or vanish) without being declared here.
//
// Node builtins only.

import { FACET_METRIC_LEVELS } from "./facet-metric-levels.js";

export const FACET_METRIC_ONTOLOGY_SCHEMA = "facet-metric-ontology/v1";

const L = FACET_METRIC_LEVELS;

// Entities = the things metrics are measured on (grain + upstream source).
export const ONTOLOGY_ENTITIES = Object.freeze([
  Object.freeze({ id: "host", layer: L.L0, title: "宿主机", grain: "单机 · 每次快照一个值", source: "os + statfs + process", description: "采集器所在机器的资源与采集进程本身" }),
  Object.freeze({ id: "facet_service", layer: L.L1, title: "Facet 平台服务", grain: "broker 单进程 · 每次快照瞬时值", source: "facet broker GET /api/health + GET /api/metrics（进程内环形缓冲）+ ps/错误日志", description: "Facet broker 自身运行时：存活、HTTP QPS/错误率/延迟、内存、错误日志" }),
  Object.freeze({ id: "tide_ledger", layer: L.L2, title: "Tide 任务台账", grain: "任务卡 / 事件 / 会话预算（日桶窗口）", source: "PostgreSQL tide 库（task_events / task_ledger / session_budget / task_claims / session_budget_refusals）", description: "Tide 调度与执行的领域事实" }),
  Object.freeze({ id: "tide_session_closing", layer: L.L3, title: "Tide 会话收尾", grain: "task.settled 事件（日桶窗口）", source: "tide 库 task_events kind=task.settled → tide_session_closings → tide retro report", description: "会话最后总结的分类：收尾原因、返工、gate 阻塞" }),
  Object.freeze({ id: "commitment_chain", layer: L.L3, title: "Tide 可验证承诺链", grain: "change · commitment.json 文档（当前）", source: "openspec/changes/*/commitment.json → tide commitment metrics", description: "承诺链声明、证据可复现与硬闸拦截的闭环质量面" }),
  Object.freeze({ id: "blueprint_progress", layer: L.L4, title: "产品蓝图产出", grain: "蓝图 · 故事（当前）", source: "product-blueprints/*.yaml + tide-blueprint board（本地 ledger gates）", description: "最终业务结果面；由 blueprint-progress collector 汇总各产品蓝图 board KPI（story verified 进度）" }),
  Object.freeze({ id: "capability_loop", layer: L.L4, title: "能力装配自迭代闭环", grain: "能力 · 近 7 天时间窗（每次快照一个值）", source: "work book（tasks/evidence/ledger 的 capabilitySet 快照）+ capability catalog → capabilityAttribution/proposeCapabilityRevisions", description: "按能力归因验收结果并产出带人批的修订草稿；由 capability-loop collector 读 lib/capability-loop.js 发出" }),
]);

const HOST = "host";
const TIDE = "tide";
const RETRO = "tide-retro";
const COMMITMENT = "tide-commitment";
const BLUEPRINT = "blueprint-progress";
const CAPABILITY = "capability-loop";

const m = (id, layer, collector, entity, unit, direction, label, definition, formula, source, wired = true) =>
  Object.freeze({ id, layer, collector, entity, unit, direction, label, definition, formula, source, wired, baseline: wired ? "7d-median" : "none" });

export const ONTOLOGY_METRICS = Object.freeze([
  // ── L0 host (collector: host) ──────────────────────────────────────────────
  m("host.disk_free_pct", L.L0, HOST, "host", "%", "up", "根卷可用空间占比", "根卷剩余可用字节占总容量的百分比，越高越安全", "bavail*bsize / (blocks*bsize) * 100", "statfs('/')"),
  m("host.disk_used_pct", L.L0, HOST, "host", "%", "down", "根卷使用率", "根卷已用占比，越高越接近写满", "100 - host.disk_free_pct", "statfs('/')"),
  m("host.mem_free_pct", L.L0, HOST, "host", "%", "up", "内存空闲占比", "系统空闲内存占比，越低越可能触发换页", "freemem() / totalmem() * 100", "os.freemem/totalmem"),
  m("host.load1", L.L0, HOST, "host", "load", "down", "1 分钟系统负载", "近 1 分钟平均可运行队列长度", "os.loadavg()[0]", "os.loadavg"),
  m("host.load5", L.L0, HOST, "host", "load", "down", "5 分钟系统负载", "近 5 分钟平均负载", "os.loadavg()[1]", "os.loadavg"),
  m("host.load15", L.L0, HOST, "host", "load", "down", "15 分钟系统负载", "近 15 分钟平均负载", "os.loadavg()[2]", "os.loadavg"),
  m("host.rss_bytes", L.L0, HOST, "host", "bytes", "info", "采集进程 RSS", "facet metrics snapshot 进程自身常驻内存，仅作读数", "process.memoryUsage().rss", "process.memoryUsage"),
  m("host.uptime_sec", L.L0, HOST, "host", "s", "info", "系统运行时长", "宿主机自启动以来的秒数", "os.uptime()", "os.uptime"),

  // ── L1 platform (collector: facet-platform) ───────────────────────────────
  m("facet.broker_up", L.L1, "facet-platform", "facet_service", "bool", "up", "broker 存活", "facet broker /api/health 返回 200 记为 1，否则 0", "GET /api/health → 200 ? 1 : 0", "facet broker /api/health"),
  m("facet.broker_health_latency_ms", L.L1, "facet-platform", "facet_service", "ms", "down", "健康探测延迟", "采集器访问 /api/health 的往返耗时（毫秒）", "t(结束) - t(开始)", "facet broker /api/health"),
  m("facet.broker_requests_1m", L.L1, "facet-platform", "facet_service", "req", "info", "近 1 分钟 /api 请求数", "近 60 秒内完成的 /api/* 响应数（不含 /api/health、/api/metrics 与 SSE）", "count(samples WHERE at >= now-60s)", "facet broker /api/metrics（request-metrics.js 环形缓冲）"),
  m("facet.broker_qps_1m", L.L1, "facet-platform", "facet_service", "req/s", "info", "近 1 分钟 API QPS", "近 60 秒 /api 请求数除以 60", "facet.broker_requests_1m / 60", "facet broker /api/metrics"),
  m("facet.broker_error_rate_5m", L.L1, "facet-platform", "facet_service", "ratio", "down", "近 5 分钟 5xx 错误率", "近 5 分钟 HTTP 状态 ≥500 的响应占全部 /api 响应的比例；无样本时为 null（跳过不写 0）", "errors5m / requests5m", "facet broker /api/metrics"),
  m("facet.broker_latency_p50_ms", L.L1, "facet-platform", "facet_service", "ms", "down", "API 延迟 P50", "近 5 分钟 /api 响应耗时中位数", "p50(samples.ms)", "facet broker /api/metrics"),
  m("facet.broker_latency_p95_ms", L.L1, "facet-platform", "facet_service", "ms", "down", "API 延迟 P95", "近 5 分钟 /api 响应耗时 95 分位", "p95(samples.ms)", "facet broker /api/metrics"),
  m("facet.broker_rss_bytes", L.L1, "facet-platform", "facet_service", "bytes", "info", "broker 进程 RSS", "facet broker 进程常驻内存（/api/metrics 的 process.memoryUsage().rss；缺失退回 ps）", "process.memoryUsage().rss", "facet broker /api/metrics"),
  m("facet.broker_uptime_sec", L.L1, "facet-platform", "facet_service", "s", "info", "broker 运行时长", "facet broker 进程自启动以来秒数", "Math.round(process.uptime())", "facet broker /api/metrics"),
  m("facet.broker_err_log_bytes", L.L1, "facet-platform", "facet_service", "bytes", "down", "错误日志字节数", "broker 错误日志文件当前字节数", "stat(facet-broker.err.log).size", "/tmp/facet-broker.err.log"),
  m("facet.broker_err_log_lines", L.L1, "facet-platform", "facet_service", "lines", "down", "错误日志行数", "broker 错误日志非空行数", "count(non-empty lines)", "/tmp/facet-broker.err.log"),
  m("facet.broker_err_log_error_lines", L.L1, "facet-platform", "facet_service", "lines", "down", "错误日志 error 行数", "broker 错误日志命中 error/exception/fatal/unhandled/TypeError/ENOENT 等关键字的行数", "count(lines MATCH /error|exception|fatal|unhandled|enoent/i)", "/tmp/facet-broker.err.log"),

  // ── L2 tide execution (collector: tide) ───────────────────────────────────
  m("tide.done_cards", L.L2, TIDE, "tide_ledger", "张", "up", "完成卡数", "窗口内进入 done 的任务卡计数", "count(task_events WHERE kind='task.transition' AND detail.to='done')", "tide 库 task_events"),
  m("tide.sessions", L.L2, TIDE, "tide_ledger", "个", "info", "会话数", "窗口内新开的会话计数，仅作读数", "count(session_budget WHERE opened_at ∈ 窗)", "tide 库 session_budget"),
  m("tide.sessions_per_done_card", L.L2, TIDE, "tide_ledger", "会话/卡", "down", "每卡会话数", "每完成一张卡消耗的会话数，越低越省", "tide.sessions / tide.done_cards（分母 0 → 0）", "派生：tide.sessions, tide.done_cards"),
  m("tide.median_claim_to_settle_min", L.L2, TIDE, "tide_ledger", "分钟", "down", "claim→settle 中位分钟", "窗口内任务从 claim 到 settle 的耗时中位数", "median(closed_at - started_at)/60000（task_claims；缺失退回事件对）", "tide 库 task_claims / task_events"),
  m("tide.stale_reap", L.L2, TIDE, "tide_ledger", "次", "down", "stale_reap 次数", "窗口内因 stale 被回收的会话预算条数", "count(session_budget WHERE closed_at ∈ 窗 AND close_reason='stale_reap')", "tide 库 session_budget"),
  m("tide.timeout_events", L.L2, TIDE, "tide_ledger", "次", "down", "超时事件数", "窗口内 turn_timeout 事件数", "count(task.turn_timeout) + count(task.settled detail.reason='turn_timeout')", "tide 库 task_events"),
  m("tide.forced_redo", L.L2, TIDE, "tide_ledger", "次", "down", "强制返工数", "窗口内被强制返工的任务卡次数", "count(task_events WHERE kind='task.forced_redo')", "tide 库 task_events"),
  m("tide.refusals", L.L2, TIDE, "tide_ledger", "条", "down", "预算拒绝条数", "窗口内会话预算拒绝（claim 被拒）条数", "count(session_budget_refusals WHERE at ∈ 窗)", "tide 库 session_budget_refusals"),
  m("tide.refusals_max_live", L.L2, TIDE, "tide_ledger", "条", "down", "max-live 拒绝条数", "窗口内因活跃会话上限被拒的条数", "count(session_budget_refusals WHERE reason='max-live-sessions')", "tide 库 session_budget_refusals"),
  m("tide.queued_cards", L.L2, TIDE, "tide_ledger", "张", "info", "排队卡数", "当前处于 queued 的任务卡数（瞬时值）", "count(task_ledger WHERE status='queued')", "tide 库 task_ledger"),
  m("tide.ready_cards", L.L2, TIDE, "tide_ledger", "张", "info", "就绪卡数", "当前处于 ready 的任务卡数（瞬时值）", "count(task_ledger WHERE status='ready')", "tide 库 task_ledger"),
  m("tide.blocked_cards", L.L2, TIDE, "tide_ledger", "张", "info", "阻塞卡数", "当前处于 blocked 的任务卡数（瞬时值）", "count(task_ledger WHERE status='blocked')", "tide 库 task_ledger"),
  m("tide.live_sessions", L.L2, TIDE, "tide_ledger", "个", "info", "活跃会话数", "当前未关闭的会话预算数（瞬时值）", "count(session_budget WHERE closed_at IS NULL)", "tide 库 session_budget"),

  // ── L3 tide flow quality (collector: tide-retro) ──────────────────────────
  m("retro.settled_total", L.L3, RETRO, "tide_session_closing", "条", "info", "会话收尾总数", "当日 task.settled 收尾事件总数", "count(tide_session_closings WHERE settled_at ∈ 日桶)", "tide retro report --json"),
  m("retro.settled_ok", L.L3, RETRO, "tide_session_closing", "条", "up", "收尾 ok 数", "收尾分类为 ok 的会话数", "count(kind='ok')", "tide retro report --json"),
  m("retro.settle_ok_rate", L.L3, RETRO, "tide_session_closing", "ratio", "up", "收尾 ok 率", "收尾 ok 的会话占 settled 总数比例", "retro.settled_ok / retro.settled_total", "tide retro report --json"),
  m("retro.rework_cards", L.L3, RETRO, "tide_session_closing", "张", "down", "返工卡数", "收尾标签里含返工信号的卡数", "count(收尾 tags 含 rework/redo)", "tide retro report --json"),
  m("retro.rework_rate", L.L3, RETRO, "tide_session_closing", "ratio", "down", "返工率", "返工卡占 settled 总数比例", "retro.rework_cards / retro.settled_total", "tide retro report --json"),
  m("retro.first_pass_cards", L.L3, RETRO, "tide_session_closing", "张", "up", "一次通过卡数", "无返工/重试即收尾的卡数", "count(first-pass 收尾)", "tide retro report --json"),
  m("retro.first_pass_rate", L.L3, RETRO, "tide_session_closing", "ratio", "up", "一次通过率", "一次通过的卡占收尾 ok 卡比例", "retro.first_pass_cards / retro.settled_ok", "tide retro report --json"),
  m("retro.gate_total", L.L3, RETRO, "tide_session_closing", "次", "info", "gate 判次总数", "当日 task.gate_settled 判定总次数", "count(task.gate_settled)", "tide retro report --json"),
  m("retro.gate_pass", L.L3, RETRO, "tide_session_closing", "次", "up", "gate 通过数", "gate 判定通过次数", "count(gate pass)", "tide retro report --json"),
  m("retro.gate_pass_code", L.L3, RETRO, "tide_session_closing", "ratio", "up", "代码级 gate 通过率", "与 tide-eval/v2 gate_pass_code 同口径：pass / (gate_total - gate_infra_red)，剔 CI unknown/fail 噪声；比例制 0..1", "retro.gate_pass / (retro.gate_total - retro.gate_infra_red)", "tide retro report --json"),
  m("retro.closings_total", L.L3, RETRO, "tide_session_closing", "条", "info", "收尾打标总数", "当日收尾标签条数（含多标签）", "count(closing tags)", "tide retro report --json"),
  m("retro.timeout_events", L.L3, RETRO, "tide_session_closing", "次", "down", "收尾超时次数", "收尾分类为 timeout 的会话数", "count(closing reason=timeout)", "tide retro report --json"),

  // ── L4 blueprint outcome (collector: blueprint-progress) ──────────────────
  // ── L3 commitment chain (collector: tide-commitment) ──────────────────────
  m("commitment.declared_coverage", L.L3, COMMITMENT, "commitment_chain", "ratio", "up", "承诺链声明覆盖率", "有 commitment.json 的活跃 change 占活跃 change 总数比例；分母 0 → null", "declared / active_changes", "tide commitment metrics --json (M1)"),
  m("commitment.chain_completeness", L.L3, COMMITMENT, "commitment_chain", "ratio", "up", "声明链完整率", "通过 lintChain 的声明链占声明链总数比例；无声明 → null", "ok / declared", "tide commitment metrics --json (M2)"),
  m("commitment.evidence_reproducibility", L.L3, COMMITMENT, "commitment_chain", "ratio", "up", "证据可复现率", "带 run_id 和 reproduce 的 Evidence 占全部 Evidence 比例；无证据 → null", "reproducible / total", "tide commitment metrics --json (M3)"),
  m("commitment.decision_coverage", L.L3, COMMITMENT, "commitment_chain", "ratio", "up", "必需 VC 覆盖率", "被有效 approve 引用的 pass Evidence 覆盖的必需 VerifyCondition 比例；无必需 VC → null", "covered / required", "tide commitment metrics --json (M4)"),
  m("commitment.hard_gate_blocks", L.L3, COMMITMENT, "commitment_chain", "次", "down", "承诺链硬闸拦截数", "merge_admission 事件 detail 含 commitment-chain 的行数（只读）", "count(task_events WHERE kind='task.merge_admission' AND detail LIKE '%commitment-chain%')", "tide commitment metrics --json (M5)"),

  // ── L4 blueprint (collector: blueprint-progress) ──────────────────────────
  m("blueprint.stories_total", L.L4, BLUEPRINT, "blueprint_progress", "个", "info", "蓝图故事总数", "全部产品蓝图中声明的用户故事总数", "sum(board.kpis.total)", "product-blueprints/*.yaml + tide-blueprint board（本地 ledger gates）"),
  m("blueprint.stories_verified", L.L4, BLUEPRINT, "blueprint_progress", "个", "up", "已验证故事数", "判词为 verified 的用户故事数（验收场景证据齐备且绑定最新）", "sum(board.kpis.verified)", "product-blueprints/*.yaml + tide-blueprint board（本地 ledger gates）"),
  m("blueprint.stories_verified_rate", L.L4, BLUEPRINT, "blueprint_progress", "ratio", "up", "故事验证率", "已验证故事占故事总数比例；分母 0 → null", "blueprint.stories_verified / blueprint.stories_total", "派生：blueprint.stories_verified, blueprint.stories_total"),
  m("blueprint.stories_blocked", L.L4, BLUEPRINT, "blueprint_progress", "个", "down", "阻塞故事数", "判词为 blocked 的用户故事数", "sum(board.kpis.blocked)", "product-blueprints/*.yaml + tide-blueprint board（本地 ledger gates）"),
  m("blueprint.stories_ready", L.L4, BLUEPRINT, "blueprint_progress", "个", "info", "就绪故事数", "判词为 ready 的用户故事数", "sum(board.kpis.ready)", "product-blueprints/*.yaml + tide-blueprint board（本地 ledger gates）"),
  m("blueprint.stories_draft", L.L4, BLUEPRINT, "blueprint_progress", "个", "info", "草稿故事数", "判词为 draft 的用户故事数", "sum(board.kpis.draft)", "product-blueprints/*.yaml + tide-blueprint board（本地 ledger gates）"),

  // ── L4 capability loop (collector: capability-loop) ───────────────────────
  m("capability.snapshots", L.L4, CAPABILITY, "capability_loop", "张", "info", "带快照的任务卡数", "近 7 天 work book 中携带 capabilitySet 快照的任务卡数", "attribution.totals.snapshots", "lib/capability-loop.js → facet capability attribute"),
  m("capability.executions", L.L4, CAPABILITY, "capability_loop", "次", "info", "带快照执行次数", "近 7 天携带 capabilitySet 引用的 evidence/ledger 结算次数（同 task+digest 不双计）", "attribution.totals.executions", "lib/capability-loop.js → facet capability attribute"),
  m("capability.acceptance_pass_rate", L.L4, CAPABILITY, "capability_loop", "ratio", "up", "带快照验收通过率", "带快照执行中 verdict=pass 的占比；无执行 → null（不写 0）", "totals.pass / totals.executions", "lib/capability-loop.js → facet capability attribute"),
  m("capability.cost_misaligned", L.L4, CAPABILITY, "capability_loop", "个", "down", "成本偏离能力数", "声明 cost 与实测均摊 token 偏差超出 ±30% 带的能力数（高估 + 低估）", "costDeviation.overestimated + costDeviation.underestimated", "lib/capability-loop.js → facet capability attribute"),
  m("capability.permission_excluded", L.L4, CAPABILITY, "capability_loop", "次", "info", "权限排除次数", "近 7 天装配快照中因缺权限被 excluded(reason=permission) 的能力条目数", "attribution.excludedReasons.permission", "lib/capability-loop.js → facet capability attribute"),
  m("capability.proposals_draft", L.L4, CAPABILITY, "capability_loop", "个", "down", "待批修订草稿数", "proposeCapabilityRevisions 产出且尚未生效（全部 status=draft）的修订草稿数量", "proposals.count", "lib/capability-loop.js → facet capability propose"),
]);

// Relations: derivation / refinement / consumption edges between metrics or entities.
export const ONTOLOGY_RELATIONS = Object.freeze([
  Object.freeze({ type: "derived_from", from: "tide.sessions_per_done_card", to: ["tide.sessions", "tide.done_cards"], note: "比率指标 = 分子 / 分母" }),
  Object.freeze({ type: "derived_from", from: "host.disk_used_pct", to: ["host.disk_free_pct"], note: "互补指标" }),
  Object.freeze({ type: "derived_from", from: "retro.settle_ok_rate", to: ["retro.settled_ok", "retro.settled_total"] }),
  Object.freeze({ type: "derived_from", from: "retro.rework_rate", to: ["retro.rework_cards", "retro.settled_total"] }),
  Object.freeze({ type: "derived_from", from: "retro.first_pass_rate", to: ["retro.first_pass_cards", "retro.settled_ok"] }),
  Object.freeze({ type: "derived_from", from: "retro.gate_pass_code", to: ["retro.gate_pass", "retro.gate_total"] }),
  Object.freeze({ type: "derived_from", from: "blueprint.stories_verified_rate", to: ["blueprint.stories_verified", "blueprint.stories_total"], note: "比率指标 = 分子 / 分母" }),
  Object.freeze({ type: "refines", from: "tide-retro", to: ["tide"], note: "L3 质量指标下钻 L2 执行指标：收尾标签解释 done/sessions 背后的成败结构" }),
  Object.freeze({ type: "measures", from: "tide-retro", to: ["tide_session_closing"] }),
  Object.freeze({ type: "measures", from: COMMITMENT, to: ["commitment_chain"] }),
  Object.freeze({ type: "measures", from: "tide", to: ["tide_ledger"] }),
  Object.freeze({ type: "measures", from: "host", to: ["host"] }),
  Object.freeze({ type: "measures", from: "facet-platform", to: ["facet_service"] }),
  Object.freeze({ type: "measures", from: BLUEPRINT, to: ["blueprint_progress"] }),
  Object.freeze({ type: "measures", from: CAPABILITY, to: ["capability_loop"] }),
]);

// Honest coverage gaps (documented, not hidden). All five layers are wired as
// of 2026-12-25; keep the array shape so a future gap is declared, not hidden.
export const ONTOLOGY_GAPS = Object.freeze([]);

const VALID_DIRECTIONS = new Set(["up", "down", "info"]);

export function getOntologyMetric(id) {
  return ONTOLOGY_METRICS.find((x) => x.id === id) ?? null;
}

export function listOntologyMetrics({ layer = null, collector = null } = {}) {
  return ONTOLOGY_METRICS.filter((x) => (!layer || x.layer === layer) && (!collector || x.collector === collector));
}

export function ontologyLayersSummary() {
  const levels = Object.values(FACET_METRIC_LEVELS);
  return levels.map((layer) => {
    const metrics = ONTOLOGY_METRICS.filter((x) => x.layer === layer);
    return { layer, total: metrics.length, wired: metrics.filter((x) => x.wired).length, metrics: metrics.map((x) => x.id), gap: ONTOLOGY_GAPS.find((g) => g.layer === layer)?.gap ?? null };
  });
}

/** Schema validation of an ontology-shaped object: pure, red/green testable. */
export function validateOntology(ont = { metrics: ONTOLOGY_METRICS, entities: ONTOLOGY_ENTITIES, relations: ONTOLOGY_RELATIONS }) {
  const errors = [];
  const levels = new Set(Object.values(FACET_METRIC_LEVELS));
  const entityIds = new Set((ont.entities ?? []).map((e) => e.id));
  const seen = new Set();
  for (const metric of ont.metrics ?? []) {
    if (!metric || typeof metric.id !== "string" || !metric.id) { errors.push("metric 缺 id"); continue; }
    if (seen.has(metric.id)) errors.push(`重复指标 id: ${metric.id}`);
    seen.add(metric.id);
    if (!levels.has(metric.layer)) errors.push(`${metric.id}: 未知层 ${metric.layer}`);
    if (!VALID_DIRECTIONS.has(metric.direction)) errors.push(`${metric.id}: direction 非 up/down/info (${metric.direction})`);
    if (!entityIds.has(metric.entity)) errors.push(`${metric.id}: 未知实体 ${metric.entity}`);
    if (!metric.unit) errors.push(`${metric.id}: 缺 unit`);
    if (!metric.definition) errors.push(`${metric.id}: 缺 definition`);
    if (!metric.formula) errors.push(`${metric.id}: 缺 formula`);
    if (!metric.source) errors.push(`${metric.id}: 缺 source`);
    if (metric.entity && entityIds.has(metric.entity)) {
      const entity = ont.entities.find((e) => e.id === metric.entity);
      if (entity && entity.layer !== metric.layer && !(metric.layer === L.L3 && entity.id === "tide_session_closing")) errors.push(`${metric.id}: 层 ${metric.layer} 与实体 ${metric.entity} 层 ${entity.layer} 不一致`);
    }
  }
  const collectors = new Set((ont.metrics ?? []).map((x) => x?.collector).filter(Boolean));
  const known = new Set([...seen, ...entityIds, ...collectors]);
  for (const rel of ont.relations ?? []) {
    if (rel.from && !known.has(rel.from)) errors.push(`relation from 未声明: ${rel.from}`);
    for (const to of rel.to ?? []) if (!known.has(to)) errors.push(`relation to 未声明: ${to}`);
  }
  return { ok: errors.length === 0, errors, counts: { metrics: seen.size, entities: entityIds.size, relations: (ont.relations ?? []).length } };
}

/** Compare metric ids emitted by collectors against the ontology. */
export function ontologyCoverage(emittedIds = []) {
  const declared = new Map(ONTOLOGY_METRICS.map((x) => [x.id, x]));
  const emitted = new Set(emittedIds);
  const missing = [...emitted].filter((id) => !declared.has(id)); // emitted but undeclared
  const stale = [...declared.values()].filter((x) => x.wired && !emitted.has(x.id)).map((x) => x.id); // wired declared but not emitted
  return { ok: missing.length === 0 && stale.length === 0, missing, stale, emitted: emitted.size, declared: declared.size };
}