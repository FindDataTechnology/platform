#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// law-workbench 故事 us-lw-solution-observability 场景判据
// （change: law-workbench-solution-observability-evidence）。
// 真跑：加载兄弟仓 law-bench-internal 的真实解决方案观测实现（src/solution/legal.py、
// src/web/routes/solution.py、src/web/templates/solution_legal.html 与
// scripts/verify_legal_solution.py），以最小 FastAPI 应用 + 内存假 DB + 固定离线观测
// 经 TestClient 走 /solution 与 GET /api/solution/legal/metrics（真实 X-API-Key 鉴权通道，
// 仅 verify_key 查表换成内存假件），并由 verify_legal_solution.py 通过本机 uvicorn
// 真实 HTTP 复跑同一份验证清单、输出证据 JSON（不触网、不连库、不调真实 LLM）。
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : null; };
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) { console.error("usage: node scripts/test-law-workbench-solution-observability.mjs --story <id> --scenario <id>"); process.exit(0); }
const fail = (msg) => { console.error(`fail ${story}.${scenario}: ${msg}`); process.exit(1); };
const assert = (cond, msg) => { if (!cond) fail(msg); };

const METRICS_SCHEMA = "legal-solution-metrics/v1";
const VERIFY_SCHEMA = "legal-solution-verification/v1";
const REQUIRED_METRIC_KEYS = [
  "schema", "as_of", "overall", "health", "kpis", "workbench", "pipeline",
  "domain_quality", "retrieval", "verification",
];
const EXPECTED_HEALTH_IDS = [
  "law-workbench", "law-workbench-mcp", "legal-search-mcp", "lex-web",
  "law-rag-query", "token-gateway",
];
const EXPECTED_HEALTH_LABELS = [
  "良律工作台", "良律 MCP", "法律检索 MCP", "识律站点", "法条检索 RAG", "统一模型网关",
];
const EXPECTED_KPI_IDS = [
  "services", "workbench_matters", "workbench_runs", "citations",
  "legal_quality", "cronjobs", "retrieval", "pipeline",
];
const EXPECTED_QUALITY_IDS = [
  "grounding", "evidence", "referential", "review_lag",
  "key_hygiene", "judge", "crosswalk", "template",
];
const EXPECTED_QUALITY_LABELS = [
  "本体锚定率", "依据覆盖率", "引用完整性", "待确认时滞",
  "键归名卫生", "裁判健康探针", "映射覆盖率", "模板可评性",
];
const EXPECTED_CHECK_IDS = [
  "service_health", "legal_domain_quality", "workbench_usage",
  "retrieval_eval", "cronjobs_health", "llm_upstream",
];
const EXPECTED_CHECK_LABELS = [
  "核心服务探针", "法律域质量指标", "良律工作台线上使用/验收样本",
  "检索评测快照", "K8s CronJob 健康", "真实 LLM 端到端验证前置",
];
const PAGE_SECTIONS = [
  "法律领域解决方案 · 管理看板",
  'aria-label="核心指标"',
  'aria-label="验证体系"',
  'aria-label="服务健康"',
  'aria-label="法律域质量指标"',
  'aria-label="检索评测"',
  'aria-label="良律工作台"',
  'aria-label="入口与口径"',
  "可复跑清单（scripts/verify_legal_solution.py）",
  "服务健康探针",
  "法律域质量指标",
  "检索评测快照",
  "良律工作台运行指标",
  "K8s CronJob 状态",
];

function lawBenchRepo() {
  const reposRoot = process.env.FD_REPOS_ROOT || path.join(os.homedir(), "finddata");
  const candidates = [
    process.env.LAW_BENCH_INTERNAL_ROOT,
    path.join(reposRoot, "law-bench-internal"),
    path.join(ROOT, "..", "law-bench-internal"),
    path.join(ROOT, "..", "..", "law-bench-internal"),
  ].filter(Boolean);
  for (const c of candidates) {
    if (existsSync(path.join(c, "src", "solution", "legal.py"))
      && existsSync(path.join(c, "src", "web", "routes", "solution.py"))
      && existsSync(path.join(c, "src", "web", "templates", "solution_legal.html"))
      && existsSync(path.join(c, "scripts", "verify_legal_solution.py"))) {
      return path.resolve(c);
    }
  }
  fail(`未找到兄弟仓 law-bench-internal（可设 LAW_BENCH_INTERNAL_ROOT；尝试过：${candidates.join(", ")}）`);
}

function runProbe(repo, scenarioId) {
  const probe = path.join(ROOT, "scripts", "law-workbench-solution-observability-probe.py");
  const pythons = [
    process.env.LAW_BENCH_PYTHON,
    path.join(repo, ".venv", "bin", "python"),
    "/opt/homebrew/bin/python3.12",
    "/opt/homebrew/bin/python3",
    "python3.12",
    "python3",
    "/usr/local/bin/python3",
    "/usr/bin/python3",
  ].filter(Boolean);
  const errors = [];
  const tried = new Set();
  for (const py of pythons) {
    if (tried.has(py)) continue;
    tried.add(py);
    const out = spawnSync(py, ["-B", probe, repo, scenarioId], {
      encoding: "utf8",
      timeout: 120_000,
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
    });
    if (out.error || out.status !== 0) {
      errors.push(`${py}: ${(out.stderr || out.error?.message || out.stdout || "").trim().slice(0, 300)}`);
      continue;
    }
    try {
      const lines = String(out.stdout ?? "").trim().split("\n").filter(Boolean);
      return JSON.parse(lines[lines.length - 1]);
    } catch {
      errors.push(`${py}: 非 JSON 输出 ${String(out.stdout ?? "").slice(0, 200)}`);
    }
  }
  fail(`无法运行解决方案观测探针（${errors.join(" | ")}）`);
}

const byId = (items) => Object.fromEntries((items ?? []).map((x) => [x.id, x]));

function assertMetricsEnvelope(metrics) {
  assert(metrics && typeof metrics === "object", "指标接口应返回 JSON 对象");
  assert(metrics.schema === METRICS_SCHEMA,
    `schema 应为 ${METRICS_SCHEMA}，实为 ${metrics.schema}`);
  for (const key of REQUIRED_METRIC_KEYS) {
    assert(Object.prototype.hasOwnProperty.call(metrics, key),
      `指标 JSON 缺少必填字段 ${key}`);
  }
  assert(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00$/.test(String(metrics.as_of ?? "")),
    `as_of 应为 CST ISO 时间，实为 ${metrics.as_of}`);
  assert(metrics.solution === "legal" && metrics.title === "法律领域解决方案",
    `solution/title 不符：${metrics.solution}/${metrics.title}`);
  assert(Array.isArray(metrics.health) && metrics.health.length === 6,
    `health 应有 6 项探针，实为 ${metrics.health?.length}`);
  assert(JSON.stringify(metrics.health.map((h) => h.id)) === JSON.stringify(EXPECTED_HEALTH_IDS),
    `health 探针顺序应为 ${JSON.stringify(EXPECTED_HEALTH_IDS)}，实为 ${JSON.stringify(metrics.health.map((h) => h.id))}`);
  assert(JSON.stringify(metrics.health.map((h) => h.label)) === JSON.stringify(EXPECTED_HEALTH_LABELS),
    `health 探针 label 不符：${JSON.stringify(metrics.health.map((h) => h.label))}`);
  const core = metrics.health.filter((h) => h.group === "核心服务");
  const dep = metrics.health.filter((h) => h.group === "依赖");
  assert(core.length === 5 && dep.length === 1 && dep[0].id === "token-gateway",
    `探针分组应为 5 核心服务 + 1 依赖（统一模型网关），实为 core=${core.length}/dep=${dep.length}`);

  assert(JSON.stringify(metrics.kpis.map((k) => k.id)) === JSON.stringify(EXPECTED_KPI_IDS),
    `kpis 顺序应为 ${JSON.stringify(EXPECTED_KPI_IDS)}，实为 ${JSON.stringify(metrics.kpis.map((k) => k.id))}`);
  for (const k of metrics.kpis) {
    assert(typeof k.label === "string" && k.label.length > 0, `KPI ${k.id} 缺少 label`);
    assert(typeof k.hint === "string" && k.hint.length > 0, `KPI ${k.id} 缺少 hint/口径说明`);
    assert(typeof k.status === "string" && k.status.length > 0, `KPI ${k.id} 缺少 status`);
  }

  assert(metrics.workbench && metrics.workbench.available === true, "workbench 应可用");
  assert(metrics.pipeline && metrics.pipeline.available === true, "pipeline 应可用");

  const dq = metrics.domain_quality;
  assert(dq && dq.domain && dq.domain.key === "legal",
    `domain_quality.domain 应为 legal，实为 ${JSON.stringify(dq?.domain)}`);
  assert(JSON.stringify(dq.metrics.map((q) => q.id)) === JSON.stringify(EXPECTED_QUALITY_IDS),
    `法律域质量指标顺序应为 ${JSON.stringify(EXPECTED_QUALITY_IDS)}，实为 ${JSON.stringify(dq.metrics.map((q) => q.id))}`);
  assert(JSON.stringify(dq.metrics.map((q) => q.label)) === JSON.stringify(EXPECTED_QUALITY_LABELS),
    `法律域质量指标 label 不符：${JSON.stringify(dq.metrics.map((q) => q.label))}`);
  for (const q of dq.metrics) {
    assert(typeof q.display === "string" && q.display.length > 0, `质量指标 ${q.id} 缺少 display`);
    assert(typeof q.target === "string" && q.target.length > 0, `质量指标 ${q.id} 缺少 target`);
    assert(typeof q.status === "string" && q.status.length > 0, `质量指标 ${q.id} 缺少 status`);
    assert(typeof q.how === "string" && q.how.length > 0, `质量指标 ${q.id} 缺少口径 how`);
  }
  const crosswalk = byId(dq.metrics).crosswalk;
  assert(crosswalk.status === "na" && crosswalk.target === "不适用"
    && String(crosswalk.display).includes("不适用")
    && crosswalk.how.includes("standard-alignment"),
  `法律域 crosswalk 应标为不适用并说明口径，实为 ${JSON.stringify(crosswalk)}`);

  assert(Array.isArray(metrics.verification?.checks), "verification.checks 应为数组");
  assert(JSON.stringify(metrics.verification.checks.map((c) => c.id)) === JSON.stringify(EXPECTED_CHECK_IDS),
    `verification.checks 顺序应为 ${JSON.stringify(EXPECTED_CHECK_IDS)}，实为 ${JSON.stringify(metrics.verification.checks.map((c) => c.id))}`);
  assert(JSON.stringify(metrics.verification.checks.map((c) => c.label)) === JSON.stringify(EXPECTED_CHECK_LABELS),
    `verification.checks label 不符：${JSON.stringify(metrics.verification.checks.map((c) => c.label))}`);
  for (const c of metrics.verification.checks) {
    assert(typeof c.detail === "string" && c.detail.length > 0, `验证项 ${c.id} 缺少 detail`);
    assert(typeof c.evidence === "string" && c.evidence.length > 0, `验证项 ${c.id} 缺少 evidence`);
  }
  assert(Array.isArray(metrics.caveats) && metrics.caveats.length >= 3,
    `metrics.caveats 应说明口径与限制，实为 ${metrics.caveats?.length}`);
  const links = metrics.links ?? {};
  assert(links.workbench === "/workspace" && links.domain_team === "/d/legal/team"
    && links.pipeline_dashboard === "/dashboard"
    && links.retrieval_report === "https://bench.finddatatech.cloud/reports/legal-retrieval/",
  `links 不符：${JSON.stringify(links)}`);
}

function assertPageSections(html) {
  for (const marker of PAGE_SECTIONS) {
    assert(html.includes(marker), `看板页面缺少区块/标题标记「${marker}」`);
  }
  for (const label of EXPECTED_HEALTH_LABELS) {
    assert(html.includes(label), `看板页面服务健康表缺少「${label}」`);
  }
  for (const label of EXPECTED_QUALITY_LABELS) {
    assert(html.includes(label), `看板页面法律域质量表缺少「${label}」`);
  }
  for (const label of EXPECTED_CHECK_LABELS) {
    assert(html.includes(label), `看板页面验证体系表缺少「${label}」`);
  }
  for (const href of ["/workspace", "/d/legal/team", "/dashboard", "/api/solution/legal/metrics",
    "https://bench.finddatatech.cloud/reports/legal-retrieval/"]) {
    assert(html.includes(`href="${href}"`), `看板页面入口缺少链接 ${href}`);
  }
}

function assertVerifyScript(payload, expected) {
  const vs = payload.verify_script;
  assert(vs, "缺少 verify_legal_solution.py 复跑结果");
  assert(vs.exit_code === expected.exit_code,
    `verify_legal_solution.py 退出码应为 ${expected.exit_code}，实为 ${vs.exit_code}（stderr: ${vs.stderr}）`);
  assert(vs.stdout_is_json === true, `verify_legal_solution.py --json 应输出可解析 JSON：${vs.stderr}`);
  assert(vs.out_file_exists === true, "verify_legal_solution.py --out 未写出证据文件");
  assert(vs.out_file_matches_stdout === true, "--out 证据文件应与 stdout JSON 完全一致");
  const ev = vs.evidence;
  assert(ev.schema === VERIFY_SCHEMA, `证据 JSON schema 应为 ${VERIFY_SCHEMA}，实为 ${ev.schema}`);
  assert(String(ev.base_url ?? "").startsWith("http://127.0.0.1:"),
    `证据 base_url 应指向本地真实服务，实为 ${ev.base_url}`);
  assert(String(ev.api_url ?? "").endsWith("/api/solution/legal/metrics")
    && String(ev.page_url ?? "").endsWith("/solution"),
  `证据 api_url/page_url 不符：${ev.api_url} / ${ev.page_url}`);
  assert(ev.api_http_status === 200 && ev.page_http_status === 200,
    `证据应记录接口/页面 200，实为 ${ev.api_http_status}/${ev.page_http_status}`);
  assert(Array.isArray(ev.errors) && ev.errors.length === 0,
    `证据不应有契约/鉴权错误：${JSON.stringify(ev.errors)}`);
  assert(ev.overall === expected.overall,
    `证据 overall 应为 ${expected.overall}，实为 ${ev.overall}`);
  assert(JSON.stringify(ev.counts) === JSON.stringify(expected.counts),
    `证据 counts 应为 ${JSON.stringify(expected.counts)}，实为 ${JSON.stringify(ev.counts)}`);
  assert(JSON.stringify(ev.checks.map((c) => c.id)) === JSON.stringify([...EXPECTED_CHECK_IDS, "ui_page"]),
    `证据 checks 应为 6 个指标检查项 + ui_page，实为 ${JSON.stringify(ev.checks.map((c) => c.id))}`);
  assert(JSON.stringify(ev.checks.map((c) => c.status))
    === JSON.stringify([...expected.metrics_check_statuses, "pass"]),
  `证据 checks 状态应与指标验证清单一致并含 ui_page pass，实为 ${JSON.stringify(ev.checks.map((c) => c.status))}`);
  const ui = ev.checks[ev.checks.length - 1];
  assert(ui.id === "ui_page" && ui.detail === "页面 200，含标题与验证体系区块",
    `ui_page 检查不符：${JSON.stringify(ui)}`);
  assert(ev.metrics && ev.metrics.schema === METRICS_SCHEMA,
    `证据内嵌 metrics.schema 应为 ${METRICS_SCHEMA}`);
  assert(JSON.stringify(ev.metrics.verification.checks.map((c) => [c.id, c.status]))
    === JSON.stringify(payload.api.json.verification.checks.map((c) => [c.id, c.status])),
  "证据内嵌 metrics 验证清单应与接口当前返回一致（同一份检查可复跑）");
}

const CHECKS = {
  // ── acc-lw-obs-1：已登录且具备 content:read → GET /solution 200 展示五区块；JSON schema/字段齐全 ──
  "us-lw-solution-observability.acc-lw-obs-1": () => {
    const repo = lawBenchRepo();
    const payload = runProbe(repo, "acc-lw-obs-1");
    assert(payload.scenario === "acc-lw-obs-1", `探针场景应为 acc-lw-obs-1，实为 ${payload.scenario}`);

    // 鉴权：匿名 401、无 content:read 的 key 403；同一把具备 content:read 的 X-API-Key 可同时取页面与 JSON
    assert(payload.anonymous.page_status === 401 && payload.anonymous.api_status === 401,
      `匿名访问应为 401，实为 page=${payload.anonymous.page_status}/api=${payload.anonymous.api_status}`);
    assert(payload.no_scope.page_status === 403 && payload.no_scope.api_status === 403,
      `无 content:read 权限应为 403，实为 page=${payload.no_scope.page_status}/api=${payload.no_scope.api_status}`);

    const page = payload.page;
    assert(page.status_code === 200, `/solution 应返回 200，实为 ${page.status_code}`);
    assert(String(page.content_type ?? "").toLowerCase().includes("text/html"),
      `/solution 应为 text/html，实为 ${page.content_type}`);
    const api = payload.api;
    assert(api.status_code === 200, `/api/solution/legal/metrics 应返回 200，实为 ${api.status_code}`);
    assert(String(api.content_type ?? "").toLowerCase().includes("application/json"),
      `指标接口应为 application/json，实为 ${api.content_type}`);

    const m = api.json;
    assertMetricsEnvelope(m);

    // 正向场景：所有探针/质量项/检索/CronJob/验证项都在阈值内
    assert(m.overall.status === "healthy",
      `全绿场景 overall 应为 healthy，实为 ${JSON.stringify(m.overall)}`);
    assert(JSON.stringify(m.overall.checks) === JSON.stringify({ pass: 6 }),
      `全绿场景检查项计数应为 pass=6，实为 ${JSON.stringify(m.overall.checks)}`);
    for (const h of m.health) {
      assert(h.status === "ok", `探针 ${h.id} 应 ok，实为 ${h.status}（${h.note}）`);
      assert(typeof h.url === "string" && h.url.length > 0 && typeof h.latency_ms === "number",
        `探针 ${h.id} 缺少 url/latency_ms`);
    }
    assert(byId(m.health)["law-workbench-mcp"].http_status === null, "TCP 探针 http_status 应为 null");
    assert(byId(m.health)["token-gateway"].http_status === 200, "统一模型网关 HTTP 应为 200");

    const kpis = byId(m.kpis);
    const expectedKpis = {
      services: ["5/5", "ok"],
      workbench_matters: [2, "ok"],
      workbench_runs: ["1/2", "ok"],
      citations: [5, "ok"],
      legal_quality: ["7/7", "ok"],
      cronjobs: ["2/2", "ok"],
      retrieval: ["0.8733", "ok"],
      pipeline: ["75.0%", "ok"],
    };
    for (const [id, [value, status]] of Object.entries(expectedKpis)) {
      assert(kpis[id].value === value && kpis[id].status === status,
        `KPI ${id} 应为 ${JSON.stringify([value, status])}，实为 ${JSON.stringify([kpis[id].value, kpis[id].status])}`);
    }

    assert(JSON.stringify(m.workbench.matters) === JSON.stringify({ total: 2, open: 1, archived: 1 }),
      `workbench.matters 不符：${JSON.stringify(m.workbench.matters)}`);
    assert(JSON.stringify(m.workbench.materials)
      === JSON.stringify({ total: 3, extracted: 2, unavailable: 0, empty: 1 }),
    `workbench.materials 不符：${JSON.stringify(m.workbench.materials)}`);
    assert(m.workbench.runs.total === 2 && m.workbench.runs.done === 1
      && m.workbench.runs.active === 1 && m.workbench.runs.by_kind.length === 2,
    `workbench.runs 不符：${JSON.stringify(m.workbench.runs)}`);
    assert(JSON.stringify(m.workbench.citations)
      === JSON.stringify({ total: 5, ok: 3, warn: 1, fail: 1, unverified: 0 }),
    `workbench.citations 不符：${JSON.stringify(m.workbench.citations)}`);
    assert(JSON.stringify(m.workbench.skills) === JSON.stringify({ total: 3, shared: 1 }),
      `workbench.skills 不符：${JSON.stringify(m.workbench.skills)}`);

    assert(m.pipeline.total_runs === 6 && m.pipeline.all_pass_count === 4
      && m.pipeline.avg_pass_rate === 0.75 && m.pipeline.distinct_types === 2,
    `pipeline 聚合不符：${JSON.stringify(m.pipeline)}`);
    assert(String(m.pipeline.last_run_at ?? "").startsWith("2026-12-27T")
      && String(m.pipeline.last_run_at ?? "").endsWith("+08:00"),
    `pipeline.last_run_at 应为 CST 时间，实为 ${m.pipeline.last_run_at}`);

    assert(JSON.stringify(m.domain_quality.counts)
      === JSON.stringify({ ok: 7, warn: 0, fail: 0, unknown: 0, na: 1 }),
    `domain_quality.counts 不符：${JSON.stringify(m.domain_quality.counts)}`);
    assert(m.domain_quality.status === "ok",
      `domain_quality.status 应为 ok，实为 ${m.domain_quality.status}`);
    const quality = byId(m.domain_quality.metrics);
    assert(quality.grounding.display === "60.00%" && quality.grounding.status === "ok",
      `grounding 指标不符：${JSON.stringify(quality.grounding)}`);
    assert(quality.judge.display === "健康" && quality.judge.status === "ok",
      `judge 指标不符：${JSON.stringify(quality.judge)}`);
    assert(quality.template.display === "100.00%" && quality.template.status === "ok",
      `template 指标不符：${JSON.stringify(quality.template)}`);

    assert(m.retrieval.available === true && m.retrieval.status === "ok"
      && m.retrieval.stale === false && m.retrieval.violations.length === 0,
    `retrieval 正向摘要不符：${JSON.stringify(m.retrieval)}`);
    assert(m.retrieval.metric === "ndcg@10" && m.retrieval.macro === 0.8733
      && m.retrieval.baseline_macro === 0.8736,
    `retrieval 指标数值不符：metric=${m.retrieval.metric} macro=${m.retrieval.macro} baseline=${m.retrieval.baseline_macro}`);
    assert(JSON.stringify(m.retrieval.per_domain)
      === JSON.stringify({ case: 0.62, guide: 1.0, law: 1.0 }),
    `retrieval.per_domain 不符：${JSON.stringify(m.retrieval.per_domain)}`);
    assert(m.retrieval.golden?.total === 24 && m.retrieval.source_sha === "2bd0ab0",
      `retrieval 金集/来源不符：${JSON.stringify(m.retrieval.golden)}/${m.retrieval.source_sha}`);
    assert(m.retrieval.age_days >= 0.9 && m.retrieval.age_days <= 1.1,
      `retrieval 快照年龄应约 1 天，实为 ${m.retrieval.age_days}`);
    assert(m.retrieval.note === "金集评测在 5% 降幅门内且快照未过期",
      `retrieval.note 不符：${m.retrieval.note}`);

    assert(m.cronjobs.available === true && m.cronjobs.status === "ok"
      && m.cronjobs.namespace === "law-bench",
    `cronjobs 摘要不符：${JSON.stringify(m.cronjobs)}`);
    assert(JSON.stringify(m.cronjobs.counts) === JSON.stringify({ ok: 2, warn: 0, fail: 0 }),
      `cronjobs.counts 不符：${JSON.stringify(m.cronjobs.counts)}`);
    assert(JSON.stringify(m.cronjobs.items.map((i) => i.name))
      === JSON.stringify(["bench-consumer-probe", "fd-legal-search-eval"]),
    `cronjobs 应按名称排序，实为 ${JSON.stringify(m.cronjobs.items.map((i) => i.name))}`);
    const benchProbe = m.cronjobs.items.find((i) => i.name === "bench-consumer-probe");
    assert(benchProbe?.latest_job?.name === "bench-consumer-probe-29102"
      && benchProbe?.latest_job?.state === "succeeded" && benchProbe?.status === "ok",
    `CronJob 应取派生最新 Job 判定（旧失败 Job 不覆盖成功），实为 ${JSON.stringify(benchProbe)}`);
    assert(m.cronjobs.note.includes("2 个 CronJob（ok 2 / warn 0 / fail 0）"),
      `cronjobs.note 不符：${m.cronjobs.note}`);

    const checks = byId(m.verification.checks);
    for (const id of EXPECTED_CHECK_IDS) {
      assert(checks[id].status === "pass",
        `全绿场景验证项 ${id} 应 pass，实为 ${checks[id].status}（${checks[id].detail}）`);
    }
    assert(checks.service_health.detail === "5 个核心服务全部可达",
      `service_health.detail 不符：${checks.service_health.detail}`);
    assert(checks.workbench_usage.detail.includes("事项 2 个、运行 2 次"),
      `workbench_usage.detail 不符：${checks.workbench_usage.detail}`);
    assert(checks.retrieval_eval.detail.includes("nDCG@10 宏平均 0.8733")
      && checks.retrieval_eval.detail.includes("24 条金集")
      && checks.retrieval_eval.detail.includes("source 2bd0ab0"),
    `retrieval_eval.detail 不符：${checks.retrieval_eval.detail}`);
    assert(checks.cronjobs_health.detail.includes("2 个 CronJob 最近一次执行均正常"),
      `cronjobs_health.detail 不符：${checks.cronjobs_health.detail}`);
    assert(checks.llm_upstream.detail === "token.finddatatech.cloud/health 200；真实 chat/completions 实探成功",
      `llm_upstream.detail 不符：${checks.llm_upstream.detail}`);

    // 页面可见面：核心指标、服务健康、法律域质量指标、检索评测、验证清单
    const html = page.html;
    assertPageSections(html);
    assert(html.includes(">健康<") && !html.includes(">需关注<"),
      "全绿场景看板总体应显示「健康」而非「需关注」");
    assert(html.includes("验证项：pass=6"), "看板未展示验证项计数 pass=6");
    for (const text of ["核心服务健康", "5/5", "7/7", "2/2", "0.8733", "75.0%", "事项数"]) {
      assert(html.includes(text), `看板核心指标区缺少「${text}」`);
    }
    assert(html.includes("进行中 1 / 归档 1") && html.includes("已抽取 2 / 不可用 0 / 空 1"),
      "看板工作台区未展示事项/材料计数");
    assert(html.includes("总 5 · ok 3 / warn 1 / fail 1 / unverified 0"),
      "看板工作台区未展示引证核验计数");
    assert(html.includes("6 次运行") && html.includes("75.0%") && html.includes("4 次全过")
      && html.includes("2 个合同类型"),
    "看板工作台区未展示合同起草评测口径");
    assert(html.includes("60.00%") && html.includes("95.00%") && html.includes("100.00%")
      && html.includes("2.0 小时") && html.includes("0.00%") && html.includes("（不适用）"),
    "看板法律域质量表未展示各项数值/不适用口径");
    assert(html.includes("24 条（case 10 / guide 4 / law 10）") && html.includes("source 2bd0ab0")
      && html.includes("金集评测在 5% 降幅门内且快照未过期"),
    "看板检索评测区未展示金集/来源/结论");
    assert(html.includes("bench-consumer-probe") && html.includes("fd-legal-search-eval")
      && html.includes("bench-consumer-probe-29102") && html.includes("最近一次 Job 成功"),
    "看板 CronJob 区未展示 CronJob 名称与最新 Job 状态");
    assert(html.includes("统一模型网关") && html.includes("https://token.finddatatech.cloud/health")
      && html.includes("可达"),
    "看板服务健康表未展示统一模型网关及可达状态");
    assert(html.includes("口径与限制") && html.includes("K8s CronJob 状态读自集群 batch/v1 API"),
      "看板口径与限制区缺失");

    assertVerifyScript(payload, {
      exit_code: 0,
      overall: "healthy",
      counts: { pass: 7 },
      metrics_check_statuses: EXPECTED_CHECK_IDS.map(() => "pass"),
    });

    return "已登录 content:read：GET /solution 200 展示核心指标/服务健康/法律域质量/检索评测/验证清单/CronJob；GET /api/solution/legal/metrics 返回 schema=legal-solution-metrics/v1 且 schema/as_of/overall/health/kpis/workbench/pipeline/domain_quality/retrieval/verification 齐全；匿名 401、无权限 403；verify_legal_solution.py 复跑 healthy 产出证据 JSON（7 pass，退出 0）";
  },

  // ── acc-lw-obs-2：未实探/上游不可用/快照过期 → 显式 unknown/blocked/warn 并说明原因，不折算通过；verify 脚本可复跑 ──
  "us-lw-solution-observability.acc-lw-obs-2": () => {
    const repo = lawBenchRepo();
    const payload = runProbe(repo, "acc-lw-obs-2");
    assert(payload.scenario === "acc-lw-obs-2", `探针场景应为 acc-lw-obs-2，实为 ${payload.scenario}`);
    assert(payload.page.status_code === 200, `/solution 应返回 200，实为 ${payload.page.status_code}`);
    assert(payload.api.status_code === 200,
      `/api/solution/legal/metrics 应返回 200，实为 ${payload.api.status_code}`);
    const m = payload.api.json;
    assertMetricsEnvelope(m);

    // 总体不得折算为健康：attention + pass/warn/blocked 计数
    assert(m.overall.status === "attention",
      `存在 unknown/blocked/warn 时 overall 应为 attention，实为 ${m.overall.status}`);
    assert(JSON.stringify(m.overall.checks)
      === JSON.stringify({ pass: 2, warn: 3, blocked: 1 }),
    `overall.checks 应为 pass2/warn3/blocked1，实为 ${JSON.stringify(m.overall.checks)}`);
    const expectedStatuses = {
      service_health: "pass",
      legal_domain_quality: "pass",
      workbench_usage: "warn",
      retrieval_eval: "warn",
      cronjobs_health: "warn",
      llm_upstream: "blocked",
    };
    const checks = byId(m.verification.checks);
    for (const [id, status] of Object.entries(expectedStatuses)) {
      assert(checks[id].status === status,
        `验证项 ${id} 应为 ${status}，实为 ${checks[id].status}（${checks[id].detail}）`);
    }

    // 1) judge 未实探：显式 unknown / 未实探，不折算为通过（KPI 6/7，不是 7/7）
    const judge = byId(m.domain_quality.metrics).judge;
    assert(judge.status === "unknown", `judge 未实探应标 unknown，实为 ${judge.status}`);
    assert(judge.value === null && judge.display === "未实探",
      `judge 未实探值/展示不符：value=${judge.value} display=${judge.display}`);
    assert(judge.how.includes("未实探"),
      `judge 未实探原因应写在 how 中，实为 ${judge.how}`);
    assert(JSON.stringify(m.domain_quality.counts)
      === JSON.stringify({ ok: 6, warn: 0, fail: 0, unknown: 1, na: 1 }),
    `domain_quality.counts 应含 1 项 unknown，实为 ${JSON.stringify(m.domain_quality.counts)}`);
    const kpis = byId(m.kpis);
    assert(kpis.legal_quality.value === "6/7",
      `法律域质量达标 KPI 应把 unknown 计入分母（6/7），不得折算为通过，实为 ${kpis.legal_quality.value}`);
    assert(checks.legal_domain_quality.detail.includes("另有 1 项未实探/无物可算")
      && checks.legal_domain_quality.detail.includes("1 项不适用"),
    `legal_domain_quality 检查项应说明未实探/不适用，实为 ${checks.legal_domain_quality.detail}`);

    // 2) 统一模型网关 503：服务健康 fail，真实 LLM 验证项 blocked 并说明原因
    const token = byId(m.health)["token-gateway"];
    assert(token.status === "fail" && token.http_status === 503 && token.note === "HTTP 503",
      `统一模型网关 503 探针结果不符：${JSON.stringify(token)}`);
    assert(checks.service_health.status === "pass"
      && checks.service_health.detail === "5 个核心服务全部可达",
    `核心服务（不含依赖）应仍 5/5 可达，实为 ${JSON.stringify(checks.service_health)}`);
    assert(checks.llm_upstream.status === "blocked",
      `统一模型网关 503 时 llm_upstream 应 blocked，实为 ${checks.llm_upstream.status}`);
    assert(checks.llm_upstream.detail.includes("token.finddatatech.cloud/health HTTP 503")
      && checks.llm_upstream.detail.includes("review_table / batch_review 端到端验证暂不可跑"),
    `llm_upstream 应说明 503 原因与阻塞范围，实为 ${checks.llm_upstream.detail}`);
    assert(checks.llm_upstream.evidence === "https://token.finddatatech.cloud/health",
      `llm_upstream.evidence 应为网关健康地址，实为 ${checks.llm_upstream.evidence}`);
    assert(kpis.services.value === "5/5" && kpis.services.status === "ok",
      `核心服务健康 KPI 应为 5/5，实为 ${JSON.stringify(kpis.services)}`);

    // 3) 评测快照超过 30 天：retrieval 标 warn + stale，验证项 warn 并说明原因
    assert(m.retrieval.available === true && m.retrieval.status === "warn",
      `评测快照过期应标 warn，实为 ${JSON.stringify(m.retrieval.status)}`);
    assert(m.retrieval.stale === true && m.retrieval.age_days > 30,
      `评测快照应标 stale 且 age_days > 30，实为 stale=${m.retrieval.stale} age=${m.retrieval.age_days}`);
    assert(m.retrieval.violations.length === 0,
      `仅在快照过期（无降幅违规）时不应伪造 violations：${JSON.stringify(m.retrieval.violations)}`);
    assert(m.retrieval.note.includes("不是当前发布版本的实时复跑")
      && m.retrieval.note.includes("评测快照生成于"),
    `retrieval.note 应说明快照日期/过期原因，实为 ${m.retrieval.note}`);
    assert(checks.retrieval_eval.status === "warn",
      `retrieval_eval 应标 warn，实为 ${checks.retrieval_eval.status}`);
    assert(checks.retrieval_eval.detail.includes("nDCG@10 宏平均 0.8733")
      && checks.retrieval_eval.detail.includes("不是当前发布版本的实时复跑"),
    `retrieval_eval.detail 应带指标与过期原因，实为 ${checks.retrieval_eval.detail}`);
    assert(kpis.retrieval.status === "warn" && kpis.retrieval.value === "0.8733",
      `检索 KPI 应标 warn 并保留数值，实为 ${JSON.stringify(kpis.retrieval)}`);

    // 4) 工作台无真实样本 / CronJob 不可读：显式 warn/unknown 并说明原因
    assert(checks.workbench_usage.status === "warn"
      && checks.workbench_usage.detail.includes("ws_matters=0, ws_runs=0")
      && checks.workbench_usage.detail.includes("只能靠离线/临时数据验证"),
    `workbench_usage 应 warn 并说明空样本原因，实为 ${JSON.stringify(checks.workbench_usage)}`);
    assert(m.cronjobs.available === false && m.cronjobs.status === "unknown"
      && m.cronjobs.note.includes("K8s CronJob 读取失败"),
    `CronJob 不可读应标 unknown 并说明原因，实为 ${JSON.stringify(m.cronjobs)}`);
    assert(checks.cronjobs_health.status === "warn"
      && checks.cronjobs_health.detail.includes("K8s CronJob 读取失败"),
    `cronjobs_health 应 warn 并说明读取失败，实为 ${JSON.stringify(checks.cronjobs_health)}`);
    assert(kpis.cronjobs.status === "unknown" && kpis.cronjobs.value === "—",
      `CronJob KPI 应为 unknown/—，实为 ${JSON.stringify(kpis.cronjobs)}`);
    for (const id of ["workbench_matters", "citations"]) {
      assert(kpis[id].status === "unknown" && kpis[id].value === 0,
        `空工作台 KPI ${id} 应标 unknown，实为 ${JSON.stringify(kpis[id])}`);
    }
    assert(kpis.workbench_runs.status === "unknown" && kpis.workbench_runs.value === "0/0",
      `空工作台 KPI workbench_runs 应标 unknown/0/0，实为 ${JSON.stringify(kpis.workbench_runs)}`);

    // 看板页面可见面：全部异常项显式展示状态与原因
    const html = payload.page.html;
    assertPageSections(html);
    assert(html.includes(">需关注<") && !html.includes(">健康<"),
      "降级场景看板总体应显示「需关注」而非「健康」");
    assert(html.includes("验证项：pass=2 warn=3 blocked=1"),
      "看板未展示验证项计数 pass=2 warn=3 blocked=1");
    assert(html.includes("ls-chip unknown") && html.includes("未实探")
      && html.includes("本轮未实探（配置齐全不等于可用）"),
    "看板未显式展示 judge unknown/未实探及原因");
    assert(html.includes("ls-chip blocked") && html.includes("HTTP 503")
      && html.includes("真实 LLM 的 review_table / batch_review 端到端验证暂不可跑"),
    "看板未显式展示统一模型网关 503 阻塞项及原因");
    assert(html.includes("ls-chip warn") && html.includes("不是当前发布版本的实时复跑"),
      "看板未显式展示评测快照过期 warn 及原因");
    assert(html.includes("K8s CronJob 读取失败") && html.includes("线上尚无真实事项/运行数据")
      && html.includes("ws_matters=0, ws_runs=0"),
    "看板未显式展示 CronJob/工作台 warn 原因");
    assert(html.includes("6/7") && !html.includes("7/7"),
      "看板法律域质量达标 KPI 应显示 6/7（unknown 不计为通过）");
    assert(html.includes("token.finddatatech.cloud/health") && html.includes("https://token.finddatatech.cloud/health"),
      "看板服务健康表未展示统一模型网关地址/失败状态");

    assertVerifyScript(payload, {
      exit_code: 2,
      overall: "attention",
      counts: { pass: 3, warn: 3, blocked: 1 },
      metrics_check_statuses: EXPECTED_CHECK_IDS.map((id) => expectedStatuses[id]),
    });
    const ev = payload.verify_script.evidence;
    const evJudge = byId(ev.metrics.domain_quality.metrics).judge;
    assert(evJudge.status === "unknown" && evJudge.display === "未实探",
      `证据 JSON 内嵌 metrics 应保留 judge unknown/未实探，实为 ${JSON.stringify(evJudge)}`);
    assert(byId(ev.checks).llm_upstream.status === "blocked"
      && byId(ev.checks).retrieval_eval.status === "warn"
      && byId(ev.checks).cronjobs_health.status === "warn",
    "证据 JSON checks 应显式保留 blocked/warn 状态");
    assert(ev.overall === "attention" && ev.errors.length === 0,
      "证据 JSON 应在契约无误的前提下如实给出 attention（退出码 2 为待办而非脚本故障）");

    return "judge 未实探标 unknown（KPI 6/7 不折算通过）；统一模型网关 503 标 llm_upstream blocked 并说明真实 LLM 验证暂不可跑；评测快照 50 天标 retrieval/retrieval_eval warn 并说明过期原因；CronJob 不可读/工作台空样本标 warn/unknown；看板与 JSON 均显式展示原因；verify_legal_solution.py 经真实 HTTP 复跑输出 legal-solution-verification/v1 证据 JSON（attention，7 项 pass2/warn3/blocked1+ui_page pass，退出码 2）";
  },
};

const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
console.log(`pass ${story}.${scenario}: ${check()}`);