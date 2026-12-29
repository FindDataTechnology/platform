#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : null; };
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) { console.error("usage: node scripts/test-sentiment-analysis-stories.mjs --story <id> --scenario <id>"); process.exit(0); }
const fail = (msg) => { console.error(`fail ${story}.${scenario}: ${msg}`); process.exit(1); };
const read = (p) => readFileSync(path.join(ROOT, p), "utf8");
const load = (p) => JSON.parse(read(p));
void existsSync; void read;

const ANN = () => { try { return load("market-annotations.json"); } catch { fail("market-annotations.json 读不出"); } };
const briefs = () => { const acc = []; const walk = (o) => { if (Array.isArray(o)) { for (const v of o) walk(v); } else if (o && typeof o === "object") { if (typeof o.brief === "string") acc.push(o.brief); for (const v of Object.values(o)) walk(v); } }; walk(ANN()); return acc; };
const briefHas = (re) => briefs().some((b) => re.test(b));
const CAT = () => load("market-catalog.json");
const sentDesc = () => ((CAT().mcpServers ?? []).find((x) => /fd-sentiment|情绪打分/.test((x.name ?? "") + (x.description ?? "")))?.description) ?? "";
// 声明面登记口径：domains.json 的 sentiment 能力条目（两份副本须一致）。
const sentimentCapabilityTexts = () => ["web/public/domains.json", "facet/web/public/domains.json"].map((rel) => {
  const dj = (() => { try { return load(rel); } catch { fail(`${rel} 读不出`); } })();
  const cap = (dj.capabilities ?? []).find((c) => c?.id === "sentiment");
  if (!cap) fail(`${rel} 缺 sentiment 能力条目`);
  return { rel, text: `${cap.description ?? ""}\n${cap.description_en ?? ""}` };
});
const sentToolBrief = (name) => (((load("market-annotations.json").entries ?? {})["fd-sentiment"]?.annotation?.tools ?? {})[name]?.canonical?.brief) ?? "";

// 批量失败隔离的真跑探针：实现本体在兄弟仓 fd-sentiment（不触网、临时 SQLite），
// 这里只定位兄弟仓与可跑 fastmcp 的 Python，再由 Python 探针驱动真实 score_batch /
// retry_failed MCP 工具并断言两条验收场景。
function sentimentRepo() {
  const reposRoot = process.env.FD_REPOS_ROOT || path.join(os.homedir(), "finddata");
  const candidates = [
    process.env.FD_SENTIMENT_ROOT,
    path.join(reposRoot, "fd-sentiment"),
    path.join(ROOT, "..", "fd-sentiment"),
    path.join(ROOT, "..", "..", "fd-sentiment"),
  ].filter(Boolean);
  for (const cand of candidates) {
    if (existsSync(path.join(cand, "fd_sentiment", "batch.py"))) return path.resolve(cand);
  }
  fail(`未找到兄弟仓 fd-sentiment（可设 FD_SENTIMENT_ROOT；尝试过：${candidates.join(", ")}）`);
}

function sentimentPython(repo) {
  const candidates = [
    process.env.FD_SENTIMENT_PYTHON,
    path.join(repo, ".venv", "bin", "python"),
    "/opt/homebrew/bin/python3.12",
    "/opt/homebrew/bin/python3",
    "python3",
    "/usr/bin/python3",
  ].filter(Boolean);
  const tried = [];
  for (const py of [...new Set(candidates)]) {
    if (py.includes(path.sep) && !existsSync(py)) continue;
    const probe = spawnSync(py, ["-c", "import fastmcp"], {
      cwd: repo,
      encoding: "utf8",
      timeout: 20_000,
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
    });
    if (probe.status === 0) return py;
    tried.push(`${py}: ${String(probe.stderr || probe.error?.message || "").trim().slice(0, 160)}`);
  }
  fail(`找不到能跑 fd-sentiment 的 Python（可设 FD_SENTIMENT_PYTHON；${tried.join(" | ") || "无候选"}）`);
}

function isolationProbe(scenario) {
  const repo = sentimentRepo();
  const python = sentimentPython(repo);
  const probeScript = path.join(ROOT, "scripts", "sentiment-batch-isolation-probe.py");
  const res = spawnSync(python, ["-B", probeScript, repo, scenario], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 120_000,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1", FD_SENTIMENT_PG_URI: "" },
  });
  if (res.error) fail(`无法运行批量隔离探针：${res.error.message}`);
  const raw = `${res.stderr ?? ""}\n${res.stdout ?? ""}`.trim();
  const lines = String(res.stdout ?? "").trim().split("\n").filter(Boolean);
  let parsed = null;
  try { parsed = JSON.parse(lines[lines.length - 1]); } catch { /* 由下方报错 */ }
  if (!parsed) fail(`批量隔离探针无 JSON 输出（exit ${res.status}）：${raw.slice(-600)}`);
  if (res.status !== 0 || parsed.ok !== true) fail(`批量隔离探针失败（${scenario}）：${parsed.error || raw.slice(-600)}`);
  if (parsed.scenario !== scenario) fail(`探针 scenario 不符：${parsed.scenario}`);
  return parsed.detail;
}

function progressProbe(scenario) {
  const repo = sentimentRepo();
  const python = sentimentPython(repo);
  const probeScript = path.join(ROOT, "scripts", "sentiment-batch-progress-probe.py");
  const res = spawnSync(python, ["-B", probeScript, repo, scenario], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 120_000,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1", FD_SENTIMENT_PG_URI: "" },
  });
  if (res.error) fail(`无法运行批量进度探针：${res.error.message}`);
  const raw = `${res.stderr ?? ""}\n${res.stdout ?? ""}`.trim();
  const lines = String(res.stdout ?? "").trim().split("\n").filter(Boolean);
  let parsed = null;
  try { parsed = JSON.parse(lines[lines.length - 1]); } catch { /* 由下方报错 */ }
  if (!parsed) fail(`批量进度探针无 JSON 输出（exit ${res.status}）：${raw.slice(-600)}`);
  if (res.status !== 0 || parsed.ok !== true) fail(`批量进度探针失败（${scenario}）：${parsed.error || raw.slice(-600)}`);
  if (parsed.scenario !== scenario) fail(`探针 scenario 不符：${parsed.scenario}`);
  return parsed.detail;
}

// 在线撤回的真跑探针：实现本体在兄弟仓 fd-sentiment（不触网、临时 SQLite），
// 通过真实 MCP 工具面跑 score_document / revoke_score / list_scores / get_score。
function revokeProbe(scenario) {
  const repo = sentimentRepo();
  const python = sentimentPython(repo);
  const probeScript = path.join(ROOT, "scripts", "sentiment-revoke-probe.py");
  const res = spawnSync(python, ["-B", probeScript, repo, scenario], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 120_000,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1", FD_SENTIMENT_PG_URI: "" },
  });
  if (res.error) fail(`无法运行在线撤回探针：${res.error.message}`);
  const raw = `${res.stderr ?? ""}\n${res.stdout ?? ""}`.trim();
  const lines = String(res.stdout ?? "").trim().split("\n").filter(Boolean);
  let parsed = null;
  try { parsed = JSON.parse(lines[lines.length - 1]); } catch { /* 由下方报错 */ }
  if (!parsed) fail(`在线撤回探针无 JSON 输出（exit ${res.status}）：${raw.slice(-600)}`);
  if (res.status !== 0 || parsed.ok !== true) fail(`在线撤回探针失败（${scenario}）：${parsed.error || raw.slice(-600)}`);
  if (parsed.scenario !== scenario) fail(`探针 scenario 不符：${parsed.scenario}`);
  return parsed.detail;
}

// 整批导出的真跑探针：实现本体在兄弟仓 fd-sentiment（不触网、临时 SQLite），
// 通过真实 MCP 工具面跑 score_batch / list_scores / get_task_status / export_score_batch。
function exportProbe(scenario) {
  const repo = sentimentRepo();
  const python = sentimentPython(repo);
  const probeScript = path.join(ROOT, "scripts", "sentiment-export-probe.py");
  const res = spawnSync(python, ["-B", probeScript, repo, scenario], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 120_000,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1", FD_SENTIMENT_PG_URI: "" },
  });
  if (res.error) fail(`无法运行整批导出探针：${res.error.message}`);
  const raw = `${res.stderr ?? ""}\n${res.stdout ?? ""}`.trim();
  const lines = String(res.stdout ?? "").trim().split("\n").filter(Boolean);
  let parsed = null;
  try { parsed = JSON.parse(lines[lines.length - 1]); } catch { /* 由下方报错 */ }
  if (!parsed) fail(`整批导出探针无 JSON 输出（exit ${res.status}）：${raw.slice(-600)}`);
  if (res.status !== 0 || parsed.ok !== true) fail(`整批导出探针失败（${scenario}）：${parsed.error || raw.slice(-600)}`);
  if (parsed.scenario !== scenario) fail(`探针 scenario 不符：${parsed.scenario}`);
  return parsed.detail;
}

// 按批次回查的真实探针：实现本体在兄弟仓 fd-sentiment（不触网、临时 SQLite），
// 通过真实 MCP 工具面跑 score_batch / list_score_batches / get_score_batch /
// list_scores，并经真实 ASGI 应用（Starlette TestClient）请求 /review 页面。
function batchReviewProbe(scenario) {
  const repo = sentimentRepo();
  const python = sentimentPython(repo);
  const probeScript = path.join(ROOT, "scripts", "sentiment-batch-review-probe.py");
  const res = spawnSync(python, ["-B", probeScript, repo, scenario], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 120_000,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1", FD_SENTIMENT_PG_URI: "" },
  });
  if (res.error) fail(`无法运行按批次回查探针：${res.error.message}`);
  const raw = `${res.stderr ?? ""}\n${res.stdout ?? ""}`.trim();
  const lines = String(res.stdout ?? "").trim().split("\n").filter(Boolean);
  let parsed = null;
  try { parsed = JSON.parse(lines[lines.length - 1]); } catch { /* 由下方报错 */ }
  if (!parsed) fail(`按批次回查探针无 JSON 输出（exit ${res.status}）：${raw.slice(-600)}`);
  if (res.status !== 0 || parsed.ok !== true) fail(`按批次回查探针失败（${scenario}）：${parsed.error || raw.slice(-600)}`);
  if (parsed.scenario !== scenario) fail(`探针 scenario 不符：${parsed.scenario}`);
  return parsed.detail;
}

// 语言覆盖的真跑探针：实现本体在兄弟仓 fd-sentiment（不触网、临时 SQLite），
// 通过真实 MCP 工具面跑 current_prompt_version / score_batch / score_document / list_scores。
function languageProbe(scenario) {
  const repo = sentimentRepo();
  const python = sentimentPython(repo);
  const probeScript = path.join(ROOT, "scripts", "sentiment-language-probe.py");
  const res = spawnSync(python, ["-B", probeScript, repo, scenario], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 120_000,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1", FD_SENTIMENT_PG_URI: "" },
  });
  if (res.error) fail(`无法运行语言覆盖探针：${res.error.message}`);
  const raw = `${res.stderr ?? ""}\n${res.stdout ?? ""}`.trim();
  const lines = String(res.stdout ?? "").trim().split("\n").filter(Boolean);
  let parsed = null;
  try { parsed = JSON.parse(lines[lines.length - 1]); } catch { /* 由下方报错 */ }
  if (!parsed) fail(`语言覆盖探针无 JSON 输出（exit ${res.status}）：${raw.slice(-600)}`);
  if (res.status !== 0 || parsed.ok !== true) fail(`语言覆盖探针失败（${scenario}）：${parsed.error || raw.slice(-600)}`);
  if (parsed.scenario !== scenario) fail(`探针 scenario 不符：${parsed.scenario}`);
  return parsed.detail;
}

// 置信度读数的真跑探针：实现本体在兄弟仓 fd-sentiment（不触网、临时 SQLite），
// 通过真实 MCP 工具面跑 score_batch / list_scores / get_score /
// submit_correction / list_corrections / review_correction。
function confidenceProbe(scenario) {
  const repo = sentimentRepo();
  const python = sentimentPython(repo);
  const probeScript = path.join(ROOT, "scripts", "sentiment-score-confidence-probe.py");
  const res = spawnSync(python, ["-B", probeScript, repo, scenario], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 120_000,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1", FD_SENTIMENT_PG_URI: "" },
  });
  if (res.error) fail(`无法运行置信度读数探针：${res.error.message}`);
  const raw = `${res.stderr ?? ""}\n${res.stdout ?? ""}`.trim();
  const lines = String(res.stdout ?? "").trim().split("\n").filter(Boolean);
  let parsed = null;
  try { parsed = JSON.parse(lines[lines.length - 1]); } catch { /* 由下方报错 */ }
  if (!parsed) fail(`置信度读数探针无 JSON 输出（exit ${res.status}）：${raw.slice(-600)}`);
  if (res.status !== 0 || parsed.ok !== true) fail(`置信度读数探针失败（${scenario}）：${parsed.error || raw.slice(-600)}`);
  if (parsed.scenario !== scenario) fail(`探针 scenario 不符：${parsed.scenario}`);
  return parsed.detail;
}

// 漂移告警的真跑探针：实现本体在兄弟仓 fd-sentiment（不触网、临时 SQLite），
// 通过真实 MCP 工具面跑 current_prompt_version / score_batch / list_scores /
// check_drift_alerts / list_drift_alerts。
function driftProbe(scenario) {
  const repo = sentimentRepo();
  const python = sentimentPython(repo);
  const probeScript = path.join(ROOT, "scripts", "sentiment-calibration-drift-probe.py");
  const res = spawnSync(python, ["-B", probeScript, repo, scenario], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 180_000,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1", FD_SENTIMENT_PG_URI: "" },
  });
  if (res.error) fail(`无法运行漂移告警探针：${res.error.message}`);
  const raw = `${res.stderr ?? ""}\n${res.stdout ?? ""}`.trim();
  const lines = String(res.stdout ?? "").trim().split("\n").filter(Boolean);
  let parsed = null;
  try { parsed = JSON.parse(lines[lines.length - 1]); } catch { /* 由下方报错 */ }
  if (!parsed) fail(`漂移告警探针无 JSON 输出（exit ${res.status}）：${raw.slice(-600)}`);
  if (res.status !== 0 || parsed.ok !== true) fail(`漂移告警探针失败（${scenario}）：${parsed.error || raw.slice(-600)}`);
  if (parsed.scenario !== scenario) fail(`探针 scenario 不符：${parsed.scenario}`);
  return parsed.detail;
}

// 错分纠错反馈的真跑探针：实现本体在兄弟仓 fd-sentiment（不触网、临时 SQLite），
// 通过真实 MCP 工具面跑 score_document / submit_correction / list_corrections /
// review_correction / get_score。
function correctionProbe(scenario) {
  const repo = sentimentRepo();
  const python = sentimentPython(repo);
  const probeScript = path.join(ROOT, "scripts", "sentiment-correction-feedback-probe.py");
  const res = spawnSync(python, ["-B", probeScript, repo, scenario], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 120_000,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1", FD_SENTIMENT_PG_URI: "" },
  });
  if (res.error) fail(`无法运行纠错反馈探针：${res.error.message}`);
  const raw = `${res.stderr ?? ""}\n${res.stdout ?? ""}`.trim();
  const lines = String(res.stdout ?? "").trim().split("\n").filter(Boolean);
  let parsed = null;
  try { parsed = JSON.parse(lines[lines.length - 1]); } catch { /* 由下方报错 */ }
  if (!parsed) fail(`纠错反馈探针无 JSON 输出（exit ${res.status}）：${raw.slice(-600)}`);
  if (res.status !== 0 || parsed.ok !== true) fail(`纠错反馈探针失败（${scenario}）：${parsed.error || raw.slice(-600)}`);
  if (parsed.scenario !== scenario) fail(`探针 scenario 不符：${parsed.scenario}`);
  return parsed.detail;
}

// 金标评测与置信度校准的真跑探针：实现本体在兄弟仓 fd-sentiment（不触网、临时 SQLite），
// 通过真实 MCP 工具面跑 run_evaluation / compare_evaluations。
function goldEvalProbe(scenario) {
  const repo = sentimentRepo();
  const python = sentimentPython(repo);
  const probeScript = path.join(ROOT, "scripts", "sentiment-gold-eval-probe.py");
  const res = spawnSync(python, ["-B", probeScript, repo, scenario], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 120_000,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1", FD_SENTIMENT_PG_URI: "" },
  });
  if (res.error) fail(`无法运行金标评测探针：${res.error.message}`);
  const raw = `${res.stderr ?? ""}\n${res.stdout ?? ""}`.trim();
  const lines = String(res.stdout ?? "").trim().split("\n").filter(Boolean);
  let parsed = null;
  try { parsed = JSON.parse(lines[lines.length - 1]); } catch { /* 由下方报错 */ }
  if (!parsed) fail(`金标评测探针无 JSON 输出（exit ${res.status}）：${raw.slice(-600)}`);
  if (res.status !== 0 || parsed.ok !== true) fail(`金标评测探针失败（${scenario}）：${parsed.error || raw.slice(-600)}`);
  if (parsed.scenario !== scenario) fail(`探针 scenario 不符：${parsed.scenario}`);
  return parsed.detail;
}

// 文本保留策略的真跑探针：实现本体在兄弟仓 fd-sentiment（不触网、临时 SQLite），
// 通过真实 MCP 工具面跑 get_retention_policy / score_document / score_batch /
// get_score / list_scores / list_score_batches / get_score_batch /
// export_score_batch / get_task_status 与 /review 回查面。
function retentionProbe(scenario) {
  const repo = sentimentRepo();
  const python = sentimentPython(repo);
  const probeScript = path.join(ROOT, "scripts", "sentiment-retention-policy-probe.py");
  const res = spawnSync(python, ["-B", probeScript, repo, scenario], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 120_000,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1", FD_SENTIMENT_PG_URI: "" },
  });
  if (res.error) fail(`无法运行文本保留策略探针：${res.error.message}`);
  const raw = `${res.stderr ?? ""}\n${res.stdout ?? ""}`.trim();
  const lines = String(res.stdout ?? "").trim().split("\n").filter(Boolean);
  let parsed = null;
  try { parsed = JSON.parse(lines[lines.length - 1]); } catch { /* 由下方报错 */ }
  if (!parsed) fail(`文本保留策略探针无 JSON 输出（exit ${res.status}）：${raw.slice(-600)}`);
  if (res.status !== 0 || parsed.ok !== true) fail(`文本保留策略探针失败（${scenario}）：${parsed.error || raw.slice(-600)}`);
  if (parsed.scenario !== scenario) fail(`探针 scenario 不符：${parsed.scenario}`);
  return parsed.detail;
}

// 首跑者三步 quickstart 的真跑探针：实现本体在兄弟仓 fd-sentiment（不触网、临时 SQLite），
// 指引源是本仓两份 domains.json 的 serious-social.quickstart_guide；真跑 run_quickstart
// （装 pack + 凭据/通道预检 → score_batch quickstart 语料 → 按 doc_id 回查并渲染 /review 页面）。
function quickstartProbe(scenario) {
  const repo = sentimentRepo();
  const python = sentimentPython(repo);
  const probeScript = path.join(ROOT, "scripts", "sentiment-quickstart-probe.py");
  const res = spawnSync(python, ["-B", probeScript, repo, scenario], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 120_000,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1", FD_SENTIMENT_PG_URI: "" },
  });
  if (res.error) fail(`无法运行首跑者 quickstart 探针：${res.error.message}`);
  const raw = `${res.stderr ?? ""}\n${res.stdout ?? ""}`.trim();
  const lines = String(res.stdout ?? "").trim().split("\n").filter(Boolean);
  let parsed = null;
  try { parsed = JSON.parse(lines[lines.length - 1]); } catch { /* 由下方报错 */ }
  if (!parsed) fail(`首跑者 quickstart 探针无 JSON 输出（exit ${res.status}）：${raw.slice(-600)}`);
  if (res.status !== 0 || parsed.ok !== true) fail(`首跑者 quickstart 探针失败（${scenario}）：${parsed.error || raw.slice(-600)}`);
  if (parsed.scenario !== scenario) fail(`探针 scenario 不符：${parsed.scenario}`);
  return parsed.detail;
}

const CHECKS = {
  "us-ss-batch-score.acc-ss-batch-1": () => {
    const d = sentDesc();
    if (!/score_batch|情绪打分|Sentiment scoring/.test(d)) fail("fd-sentiment 条目未声明打分 MCP 面");
    if (!briefHas(/batch jobs|batch/)) fail("market-annotations 无批处理注解（计数返回形态无可判对象）");
    return "打分 MCP 面在册且注解有 batch jobs 锚";
  },
  "us-ss-batch-score.acc-ss-batch-2": () => {
    if (!briefHas(/retry_failed|retry/)) fail("market-annotations 无 retry_failed 注解（只重跑失败项的语义无可判对象）");
    return "retry_failed 注解在";
  },
  "us-ss-audit.acc-ss-audit-1": () => {
    if (!briefHas(/evidence_spans/)) fail("注解未见 evidence_spans（逐字子串+char span 的审计语义无可判对象）");
    if (!briefHas(/score.*band.*confidence|SentimentScore/)) fail("注解未见 score/band/confidence 三联");
    return "evidence_spans + score/band/confidence 注解在";
  },
  "us-ss-audit.acc-ss-audit-2": () => {
    if (!briefHas(/no model call/)) fail("注解未声明「不调用模型」（审计读取的核心语义）");
    if (!briefHas(/found false|found=false|Returns found false/)) fail("注解未声明 found=false 语义（不拿邻近记录冒充）");
    return "no-model-call + found=false 注解在";
  },
  "us-ss-model-version.acc-ss-version-1": () => {
    if (!briefHas(/declared_matches_actual/)) fail("注解未见 declared_matches_actual（漂移标注的可判对象不在）");
    return "declared_matches_actual 注解在";
  },
  "us-ss-model-version.acc-ss-version-2": () => {
    if (!briefHas(/prompt_version/) || !briefHas(/filter/)) fail("注解未见 prompt_version 过滤语义（版本并存的可判对象不在）");
    return "prompt_version 过滤注解在";
  },
  "us-ss-not-index.acc-ss-index-1": () => {
    if (!briefHas(/per-band/)) fail("注解未见 per-band 计数（分布统计而非指数的形态无可判对象）");
    if (!/非情绪指数|not a sentiment index|明确非/.test(sentDesc())) fail("fd-sentiment 描述未声明「非情绪指数」");
    return "per-band 注解 + 非指数声明在";
  },
  "us-ss-not-index.acc-ss-index-2": () => {
    const p = "docs/fleet-templates/staging/teams/intel-sentiment.json";
    if (!existsSync(path.join(ROOT, p))) fail(`${p} 不在（「模型分」文案纪律的可判对象不在）`);
    let team;
    try { team = JSON.parse(read(p)); } catch { fail(`${p} 不是合法 JSON`); }
    const t = JSON.stringify(team);
    if (!/模型分/.test(t)) fail("团队模板未标注「模型分」口径");
    if (!/prompt_version|口径/.test(t)) fail("团队模板未记打分口径版本");
    return "团队模板「模型分」+口径版本条款在";
  },
  "us-ss-batch-failure-isolation.acc-ss-isolation-1": () => {
    if (!briefHas(/one failure does not stop the run/)) fail("market-annotations score_batch 未声明单条失败不中断整批");
    return isolationProbe("acc-ss-isolation-1");
  },
  "us-ss-batch-failure-isolation.acc-ss-isolation-2": () => {
    if (!briefHas(/skipped_already_ok/)) fail("market-annotations retry_failed 未声明 skipped_already_ok");
    return isolationProbe("acc-ss-isolation-2");
  },
  "us-ss-batch-progress.acc-ss-prog-1": () => {
    if (!briefHas(/counts of pending\/ok\/failed/)) fail("market-annotations get_task_status 未声明 pending/ok/failed 计数");
    return progressProbe("acc-ss-prog-1");
  },
  "us-ss-batch-progress.acc-ss-prog-2": () => {
    if (!briefHas(/progress is recomputed from item states/)) fail("market-annotations get_task_status 未声明进度由条目状态重算");
    return progressProbe("acc-ss-prog-2");
  },
  "us-ss-calibration-drift-alert.acc-ss-drift-1": () => {
    if (!briefHas(/declared_matches_actual=false/)) fail("market-annotations check_drift_alerts 未声明 declared_matches_actual=false 与差异明细");
    return driftProbe("acc-ss-drift-1");
  },
  "us-ss-calibration-drift-alert.acc-ss-drift-2": () => {
    if (!briefHas(/drop_threshold/)) fail("market-annotations check_drift_alerts 未声明 drop_threshold 阈值语义");
    return driftProbe("acc-ss-drift-2");
  },
  "us-ss-economy-online-revoke.acc-ss-revoke-1": () => {
    if (!briefHas(/include_revoked/)) fail("market-annotations 未声明 list_scores 默认隐藏已撤回记录与 include_revoked=true 回查");
    if (!briefHas(/original_score/)) fail("market-annotations 未声明撤回保留原始分历史 original_score");
    return revokeProbe("acc-ss-revoke-1");
  },
  "us-ss-economy-online-revoke.acc-ss-revoke-2": () => {
    if (!briefHas(/revoked_at/)) fail("market-annotations 未声明 get_score 明示撤销态与撤回时间 revoked_at");
    if (!briefHas(/never the old score as current/)) fail("market-annotations 未声明撤回后不把旧分当现行分返回");
    return revokeProbe("acc-ss-revoke-2");
  },
  "us-ss-export.acc-ss-exp-1": () => {
    if (!briefHas(/export_score_batch/)) fail("market-annotations 无 export_score_batch 注解（整批导出无可判对象）");
    if (!briefHas(/text, score, source and batch_id/)) fail("market-annotations 未声明导出逐条含 text/score/source/batch_id");
    return exportProbe("acc-ss-exp-1");
  },
  "us-ss-export.acc-ss-exp-2": () => {
    if (!briefHas(/found=false/)) fail("market-annotations 未声明批次不存在返回 found=false");
    if (!briefHas(/empty file/)) fail("market-annotations 未声明不产出空文件冒充成功");
    return exportProbe("acc-ss-exp-2");
  },
  "us-ss-batch-review.acc-ss-review-1": () => {
    if (!briefHas(/list_score_batches/)) fail("market-annotations 未登记 list_score_batches（按批次分组的口径不在）");
    if (!briefHas(/get_score_batch/)) fail("market-annotations 未登记 get_score_batch（批次标识整批取回的口径不在）");
    if (!briefHas(/batch_id/)) fail("market-annotations 未声明 batch_id 批次标识");
    for (const { rel, text } of sentimentCapabilityTexts()) {
      if (!/按批次|by batch|grouped by batch/i.test(text)) fail(`${rel} sentiment 能力未登记「按批次浏览」`);
      if (!/\/review/.test(text)) fail(`${rel} sentiment 能力未登记 /review 回查页`);
      if (!/batch_id/.test(text)) fail(`${rel} sentiment 能力未登记 batch_id 整批取回`);
    }
    return batchReviewProbe("acc-ss-review-1");
  },
  "us-ss-batch-review.acc-ss-review-2": () => {
    if (!briefHas(/doc_id/)) fail("market-annotations list_scores 未声明 doc_id 过滤");
    if (!briefHas(/prompt_version/)) fail("market-annotations list_scores 未声明 prompt_version 过滤");
    if (!briefHas(/since\/until/)) fail("market-annotations list_scores 未声明 since/until 时间窗过滤");
    if (!briefHas(/as_of/)) fail("market-annotations list_scores 未声明每条带 as_of");
    if (!briefHas(/evidence_spans/)) fail("market-annotations list_scores 未声明每条带 evidence_spans");
    if (!briefHas(/does not impersonate batch review/)) fail("market-annotations 未声明时间窗筛选不冒充按批次回查");
    return batchReviewProbe("acc-ss-review-2");
  },
  "us-ss-language-coverage.acc-ss-lang-1": () => {
    if (!briefHas(/language_coverage/)) fail("market-annotations 未声明评分结果的语言覆盖标注 language_coverage");
    if (!briefHas(/mixed_quality/)) fail("market-annotations 未声明混排低质 mixed_quality 明示");
    if (!briefHas(/score=null \(never 0\)/)) fail("market-annotations 未声明不覆盖条目 score=null（而非 0 分）");
    return languageProbe("acc-ss-lang-1");
  },
  "us-ss-language-coverage.acc-ss-lang-2": () => {
    if (!briefHas(/language_not_covered/)) fail("market-annotations 未声明不覆盖语言的拒绝错误 language_not_covered");
    if (!briefHas(/supported_range/)) fail("market-annotations 未声明批次级拒绝说明支持范围 supported_range");
    if (!briefHas(/all-English batch/)) fail("market-annotations 未声明全英文批次级明示拒绝");
    return languageProbe("acc-ss-lang-2");
  },
  "us-ss-score-confidence.acc-ss-conf-1": () => confidenceProbe("acc-ss-conf-1"),
  "us-ss-score-confidence.acc-ss-conf-2": () => confidenceProbe("acc-ss-conf-2"),
  "us-ss-correction-feedback.acc-ss-corr-1": () => {
    const brief = sentToolBrief("submit_correction");
    if (!brief) fail("market-annotations 未登记 submit_correction 注解");
    if (!/review queue/.test(brief)) fail("market-annotations submit_correction 未声明进入复核队列");
    if (!/score_record_modified=false/.test(brief)) fail("market-annotations 未声明 score_record_modified=false（原评分不被改写的可判对象不在）");
    return correctionProbe("acc-ss-corr-1");
  },
  "us-ss-correction-feedback.acc-ss-corr-2": () => {
    const listBrief = sentToolBrief("list_corrections");
    if (!/correction review queue/.test(listBrief)) fail("market-annotations 未登记 list_corrections 纠错复核队列注解");
    if (!/resolution_note/.test(listBrief)) fail("market-annotations 未声明纠错处理状态 resolution_note");
    if (!sentToolBrief("review_correction")) fail("market-annotations 未登记 review_correction 注解");
    if (!/corrections \/ correction_count/.test(sentToolBrief("get_score"))) fail("market-annotations get_score 未声明带回关联纠错与处理状态");
    return correctionProbe("acc-ss-corr-2");
  },
  "us-ss-gold-eval.acc-ss-eval-1": () => {
    if (!briefHas(/calibration failure flagged/)) fail("market-annotations run_evaluation 未声明校准失效显式标出");
    if (!briefHas(/per confidence bucket/)) fail("market-annotations run_evaluation 未声明按置信度分桶");
    if (!briefHas(/run_id, prompt_version and set_version/)) fail("market-annotations run_evaluation 未声明 run_id/prompt_version/set_version 落库");
    if (!/置信度校准|confidence calibration/.test(sentDesc())) fail("market-catalog fd-sentiment 描述未声明含置信度校准");
    return goldEvalProbe("acc-ss-eval-1");
  },
  "us-ss-gold-eval.acc-ss-eval-2": () => {
    if (!briefHas(/zero samples are listed rather than hidden/)) fail("market-annotations compare_evaluations 未声明零样本运行列出而不是隐藏");
    if (!briefHas(/prompt_version, model, set_version, samples, hit_rate and calibration_ok/)) fail("market-annotations compare_evaluations 未声明并列字段");
    return goldEvalProbe("acc-ss-eval-2");
  },
  "us-ss-retention-policy.acc-ss-ret-1": () => {
    const retBrief = sentToolBrief("get_retention_policy");
    if (!retBrief) fail("market-annotations 未登记 get_retention_policy 注解（保留策略的可机读声明不在）");
    if (!/default persist_text=true/.test(retBrief) || !/365 days/.test(retBrief)) fail("market-annotations get_retention_policy 未声明默认落库与 365 天保留期");
    if (!/persist_text=false stores no original text/.test(retBrief)) fail("market-annotations get_retention_policy 未声明 persist_text=false 不落库原文语义");
    if (!/persist_text/.test(sentToolBrief("score_document"))) fail("market-annotations score_document 未声明 persist_text 参数");
    if (!/persist_text/.test(sentToolBrief("score_batch"))) fail("market-annotations score_batch 未声明 persist_text 参数");
    for (const { rel, text } of sentimentCapabilityTexts()) {
      if (!/保留期|retention/i.test(text)) fail(`${rel} sentiment 能力未登记文本保留策略`);
      if (!/persist_text/.test(text)) fail(`${rel} sentiment 能力未登记 persist_text 不落库参数`);
    }
    return retentionProbe("acc-ss-ret-1");
  },
  "us-ss-retention-policy.acc-ss-ret-2": () => {
    if (!briefHas(/text_stored/)) fail("market-annotations 未声明 text_stored 记录标记");
    if (!briefHas(/text_retention_days/)) fail("market-annotations 未声明 text_retention_days 记录标记");
    if (!briefHas(/never return unstored text|no lookup surface returns it/)) fail("market-annotations 未声明不落库原文不出现在后续回查面");
    return retentionProbe("acc-ss-ret-2");
  },
  "us-ss-quickstart-guide.acc-ss-quick-1": () => {
    const teamPath = "docs/fleet-templates/staging/teams/intel-sentiment.json";
    if (!existsSync(path.join(ROOT, teamPath))) fail(`「情报舆情团队」团队模板不在：${teamPath}`);
    let team;
    try { team = JSON.parse(read(teamPath)); } catch { fail(`${teamPath} 不是合法 JSON`); }
    if (team.name !== "情报舆情团队") fail(`团队模板名称应为「情报舆情团队」：${team.name}`);
    const guides = ["web/public/domains.json", "facet/web/public/domains.json"].map((rel) => {
      const dj = (() => { try { return load(rel); } catch { fail(`${rel} 读不出`); } })();
      const d = (dj.domains ?? []).find((x) => x?.id === "serious-social");
      if (!d) fail(`${rel} 缺 serious-social 领域条目`);
      const g = d.quickstart_guide;
      if (!g) fail(`${rel} serious-social 缺 quickstart_guide 三步指引`);
      const steps = Array.isArray(g.steps) ? g.steps : [];
      if (steps.length !== 3) fail(`${rel} quickstart_guide 应有 3 步：${steps.length}`);
      if (g.pack !== "情报舆情团队") fail(`${rel} quickstart_guide.pack 应为「情报舆情团队」：${g.pack}`);
      if (!Array.isArray(g.corpus) || g.corpus.length < 1) fail(`${rel} quickstart_guide 缺 quickstart 语料`);
      const s1 = JSON.stringify(steps[0] ?? {});
      if (!/凭据/.test(s1) || !/通道/.test(s1)) fail(`${rel} quickstart 第一步未声明凭据/通道预检`);
      const s2 = JSON.stringify(steps[1] ?? {});
      if (!/score_batch/.test(s2) || !/evidence_spans/.test(s2)) fail(`${rel} quickstart 第二步未声明 score_batch 与 evidence_spans`);
      const s3 = JSON.stringify(steps[2] ?? {});
      if (!/evidence_spans/.test(s3) || !/doc_id/.test(s3) || !/\/review/.test(s3)) fail(`${rel} quickstart 第三步未声明按 doc_id 回查 /review 页面`);
      if (g.review_url_template !== "/review?doc_id={doc_id}") fail(`${rel} quickstart_guide.review_url_template 应为 /review?doc_id={doc_id}`);
      return g;
    });
    if (JSON.stringify(guides[0]) !== JSON.stringify(guides[1])) fail("两份 domains.json 的 serious-social.quickstart_guide 不一致");
    return quickstartProbe("acc-ss-quick-1");
  },
  "us-ss-quickstart-guide.acc-ss-quick-2": () => {
    for (const rel of ["web/public/domains.json", "facet/web/public/domains.json"]) {
      const dj = (() => { try { return load(rel); } catch { fail(`${rel} 读不出`); } })();
      const d = (dj.domains ?? []).find((x) => x?.id === "serious-social");
      const pf = d?.quickstart_guide?.preflight ?? {};
      if (!Array.isArray(pf.credentials) || !pf.credentials.includes("FD_SENTIMENT_LLM_API_KEY")) fail(`${rel} quickstart_guide 未声明凭据预检项 FD_SENTIMENT_LLM_API_KEY`);
      for (const env of ["FD_SENTIMENT_LLM_BASE_URL", "FD_SENTIMENT_MODEL", "FD_SENTIMENT_CHANNEL_ENABLED"]) {
        if (!Array.isArray(pf.channel) || !pf.channel.includes(env)) fail(`${rel} quickstart_guide 未声明通道预检项 ${env}`);
      }
    }
    return quickstartProbe("acc-ss-quick-2");
  },
};
const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
console.log(`pass ${story}.${scenario}: ${check()}`);
