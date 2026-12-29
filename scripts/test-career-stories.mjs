#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// career 故事场景判据（openspec: career-story-evidence）。
// 每个场景必须写成真实锚（文件/命令/结构断言）；TODO 桩一律红。
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { load as loadYaml } from "js-yaml";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : null; };
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) { console.error("usage: node scripts/test-career-stories.mjs --story <id> --scenario <id>"); process.exit(0); }
const fail = (msg) => { console.error(`fail ${story}.${scenario}: ${msg}`); process.exit(1); };
const read = (p) => readFileSync(path.join(ROOT, p), "utf8");
const _load = (p) => JSON.parse(read(p));
const _grep = (pattern, files) => {
  try { return execFileSync("grep", ["-rn", "-E", pattern, ...files], { cwd: ROOT, encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "ignore"] }).trim(); }
  catch (e) { return e?.status === 1 || e?.status === 2 ? "" : (() => { throw e; })(); }
};
void existsSync; void read;

// career 域探针：锚 jobseeker-presets 仓的技能文档（判「技能是否声明了该行为
// 纪律」）与仓内 career-board 命令的真实输出（看板刷新：两通道合并/空态）。
const SKILLS = process.env.JOBSEEKER_DIR || path.join(ROOT, "..", "jobseeker-presets", "skills");
const skill = (name) => {
  const p = path.join(SKILLS, name, "SKILL.md");
  if (!existsSync(p)) fail(`技能不在：${name}/SKILL.md`);
  return readFileSync(p, "utf8");
};

const runBoardRefresh = (dataDir, out, now) =>
  JSON.parse(
    execFileSync(
      process.execPath,
      [path.join(ROOT, "scripts/career-board.mjs"), "refresh", "--data-dir", dataDir, "--out", out, "--json", "--now", now],
      { cwd: ROOT, encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "pipe"] },
    ),
  );
const boardKpis = (html) => {
  const map = {};
  for (const m of html.matchAll(/data-kpi="([^"]+)"[^>]*>([^<]*)</g)) map[m[1]] = m[2];
  return map;
};
const boardSection = (html, channel) => {
  const m = html.match(new RegExp(`<section[^>]*data-channel="${channel}"[\\s\\S]*?</section>`));
  if (!m) fail(`看板缺少独立的 ${channel} 通道区块`);
  return m[0];
};

const LEDGER_CLI = path.join(ROOT, "scripts/commitment-ledger.mjs");
const ATTEST_CLI = path.join(ROOT, "scripts/employer-attest.mjs");
const RECRUITER_PATH_CLI = path.join(ROOT, "scripts/recruiter-path.mjs");
const RERUN_CLI = path.join(ROOT, "scripts/verdict-rerun.mjs");
const runLedger = (args) =>
  JSON.parse(
    execFileSync(process.execPath, [LEDGER_CLI, ...args], {
      cwd: ROOT,
      encoding: "utf8",
      timeout: 30_000,
      stdio: ["ignore", "pipe", "pipe"],
    }),
  );
const runRecruiterGuide = (args) =>
  JSON.parse(
    execFileSync(process.execPath, [RECRUITER_PATH_CLI, "guide", ...args, "--json"], {
      cwd: ROOT,
      encoding: "utf8",
      timeout: 30_000,
      stdio: ["ignore", "pipe", "pipe"],
    }),
  );
const runRerun = (args) => {
  const res = spawnSync(process.execPath, [RERUN_CLI, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 60_000,
  });
  let json = null;
  try {
    json = JSON.parse(res.stdout);
  } catch {
    /* 人读面 / 错误走 stderr */
  }
  return { status: res.status, stdout: res.stdout, stderr: res.stderr, json };
};

// ── 真跑兄弟仓 fd-recruitment-mcp（us-a-import-jobposting 场景判据） ──
// 实现本体在 fd-recruitment-mcp（server.preview_job_posting / import_job_posting /
// sources 降级面）；判据不读静态文本：跑它自己的 pytest 场景用例 + 真调生产入口，
// 并核对本 change 带日期回执（receipts/import-jobposting-2026-12-29.json）。
const RECRUITMENT_CHANGE = "career-import-jobposting-evidence";
const RECRUITMENT_RECEIPT_REL = "receipts/import-jobposting-2026-12-29.json";
// 归档前回执在活跃 change 目录；收尾归档后随 change 移入
// openspec/changes/archive/<date>-career-import-jobposting-evidence/，两处都认。
const RECRUITMENT_RECEIPT = (() => {
  const active = `openspec/changes/${RECRUITMENT_CHANGE}/${RECRUITMENT_RECEIPT_REL}`;
  if (existsSync(path.join(ROOT, active))) return active;
  try {
    const dir = readdirSync(path.join(ROOT, "openspec", "changes", "archive"))
      .find((n) => n.endsWith(`-${RECRUITMENT_CHANGE}`));
    if (dir) {
      const archived = `openspec/changes/archive/${dir}/${RECRUITMENT_RECEIPT_REL}`;
      if (existsSync(path.join(ROOT, archived))) return archived;
    }
  } catch { /* archive dir not present yet */ }
  return active;
})();
const RECRUITMENT_RECEIPT_DATE = "2026-12-29";
const RECRUITMENT_PYTEST = {
  "acc-a-import-1": [
    "tests/test_3_4_events.py::test_preview_real_page_five_fields",
    "tests/test_e2e.py::test_full_flow",
    "tests/test_e2e.py::test_linkedin_export_preview_single",
    "tests/test_e2e.py::test_import_idempotent_three_times",
    "tests/test_career_compat_entry.py::test_server_entry_uses_compat_extractor",
    "tests/test_career_compat_entry.py::test_labeled_paste_entry_diffs_from_deprecated_extractor",
  ],
  "acc-a-import-2": [
    "tests/test_sources.py::test_official_api_401_degraded_no_network",
    "tests/test_sources.py::test_boss_official_api_unlawful",
    "tests/test_sources.py::test_reject_unlawful_and_user_operated",
    "tests/test_lane_cf.py::test_linkedin_mcp_unreachable_returns_local_tool_unreachable",
    "tests/test_sources.py::test_local_mcp_rejects_non_loopback",
  ],
};
function recruitmentRepoRoot() {
  const roots = [
    process.env.FD_RECRUITMENT_MCP_ROOT,
    path.join(process.env.HOME || "", "finddata", "fd-recruitment-mcp"),
    path.join(ROOT, "..", "fd-recruitment-mcp"),
    path.join(ROOT, "..", "..", "fd-recruitment-mcp"),
  ].filter(Boolean);
  for (const root of roots) {
    if (existsSync(path.join(root, "fd_recruitment_mcp", "server.py"))
      && existsSync(path.join(root, "tests", "test_3_4_events.py"))) {
      return path.resolve(root);
    }
  }
  fail(`未找到兄弟仓 fd-recruitment-mcp（可设 FD_RECRUITMENT_MCP_ROOT；尝试过：${roots.join(", ")}）`);
}
function recruitmentPython(repo) {
  const candidates = [
    process.env.FD_RECRUITMENT_MCP_PYTHON,
    path.join(repo, ".venv", "bin", "python"),
    "/opt/homebrew/bin/python3",
    "python3",
  ].filter(Boolean);
  const tried = [];
  for (const py of candidates) {
    if (py.includes(path.sep) && !existsSync(py)) continue;
    const probe = spawnSync(py, ["-c", "import pytest, pydantic, yaml, fd_recruitment_mcp; print('ok')"], {
      cwd: repo, encoding: "utf8", timeout: 30_000,
      env: { ...process.env, PYTHONPATH: repo, PYTHONDONTWRITEBYTECODE: "1" },
    });
    if (probe.status === 0) return py;
    tried.push(`${py}: ${String(probe.stderr ?? probe.stdout ?? probe.error?.message ?? "").trim().slice(0, 120)}`);
  }
  fail(`找不到能跑 fd-recruitment-mcp 场景的 Python（可设 FD_RECRUITMENT_MCP_PYTHON；${tried.join(" | ") || "无候选"}）`);
}
function runRecruitmentScenario(scenario) {
  const repo = recruitmentRepoRoot();
  const python = recruitmentPython(repo);
  const nodeIds = RECRUITMENT_PYTEST[scenario];
  if (!nodeIds) fail(`未知场景 ${scenario}`);
  const res = spawnSync(python, ["-m", "pytest", ...nodeIds, "-q", "-p", "no:cacheprovider"], {
    cwd: repo, encoding: "utf8", timeout: 180_000, maxBuffer: 8 << 20,
    env: { ...process.env, PYTHONPATH: repo, PYTHONDONTWRITEBYTECODE: "1" },
  });
  if (res.status !== 0) {
    fail(`fd-recruitment-mcp pytest 失败（${scenario}）：${String(res.stderr ?? res.stdout ?? "").trim().split("\n").slice(-3).join(" | ").slice(0, 300)}`);
  }
  const testLine = String(res.stdout ?? "").trim().split("\n").pop() ?? "";
  const probe = spawnSync(python, [
    path.join(ROOT, "scripts", "probe-recruitment-import-jobposting.py"),
    "--scenario", scenario, "--repo", repo,
  ], {
    cwd: ROOT, encoding: "utf8", timeout: 120_000,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
  });
  if (probe.status !== 0) {
    fail(`真跑探针失败（${scenario}）：${String(probe.stderr ?? probe.stdout ?? "").trim().slice(0, 500)}`);
  }
  return { repo, testLine, probeLine: String(probe.stdout ?? "").trim() };
}
function loadRecruitmentReceipt() {
  let r;
  try {
    r = JSON.parse(readFileSync(path.join(ROOT, RECRUITMENT_RECEIPT), "utf8"));
  } catch (err) {
    fail(`回执读不出 ${RECRUITMENT_RECEIPT}：${err?.message ?? err}`);
  }
  if (r?.schema !== "career-import-jobposting-receipt/v1") fail(`回执 schema=${r?.schema}`);
  if (r?.story !== "us-a-import-jobposting") fail(`回执 story=${r?.story}`);
  if (r?.date !== RECRUITMENT_RECEIPT_DATE) fail(`回执 date=${r?.date}`);
  if (!String(r?.captured_at ?? "").startsWith(RECRUITMENT_RECEIPT_DATE)) fail(`回执 captured_at=${r?.captured_at}`);
  if (r?.subject?.repo !== "fd-recruitment-mcp") fail(`回执 subject.repo=${r?.subject?.repo}`);
  if (!/^[0-9a-f]{40}$/.test(String(r?.subject?.commit ?? ""))) fail("回执缺 fd-recruitment-mcp 提交号");
  if (!r?.subject?.commit_date) fail("回执缺 commit_date");
  for (const f of ["fd_recruitment_mcp/server.py", "fd_recruitment_mcp/sources.py",
    "fd_recruitment_mcp/models.py", "fd_recruitment_mcp/compat_entry.py", "fd_recruitment_mcp/store.py"]) {
    if (!/^[0-9a-f]{64}$/.test(String(r?.subject?.file_hashes?.[f] ?? ""))) fail(`回执缺 ${f} 指纹`);
  }
  if (!Array.isArray(r?.scenarios) || !r.scenarios.includes("acc-a-import-1")
    || !r.scenarios.includes("acc-a-import-2")) {
    fail(`回执 scenarios=${JSON.stringify(r?.scenarios)}`);
  }
  // 诚实边界（task 3.1–3.3）：字段命名漂移、导出形态漂移、未知薪资口径须在回执显式登记
  const fm = r?.field_mapping ?? {};
  const fmSource = String(fm.source_id ?? "");
  const fmFetched = String(fm.fetched_at ?? "");
  if (!fmSource.includes("job_id") || !fmSource.includes("source_job_id")) {
    fail(`回执 field_mapping.source_id 未登记到 job_id/source_job_id：${fmSource}`);
  }
  if (!fmFetched.includes("captured_at")) {
    fail(`回执 field_mapping.fetched_at 未登记到 captured_at：${fmFetched}`);
  }
  const notes = Array.isArray(r?.honest_notes) ? r.honest_notes.join("\n") : "";
  if (!(/source_id/.test(notes) && /job_id/.test(notes) && /captured_at/.test(notes))) {
    fail("回执 honest_notes 未登记 source_id/fetched_at → job_id/source_job_id + captured_at 命名漂移");
  }
  if (!(/JSON/.test(notes) && /CSV/i.test(notes) && /user_export/.test(notes))) {
    fail("回执 honest_notes 未登记「导出 JSON」→ CSV/user_export 形态漂移");
  }
  if (!(/user_export/.test(notes) && /salary_min\/salary_max/.test(notes) && /manual_paste/.test(notes))) {
    fail("回执 honest_notes 未登记 user_export 缺键 vs manual_paste 显式 null 的薪资口径");
  }
  return r;
}
function assertImportReceipt(r) {
  const m = r?.acc_a_import_1?.manual_paste ?? {};
  const pj = m?.preview?.job ?? {};
  if (m?.preview?.status !== "ok") fail("回执 manual_paste.preview 不是 ok");
  if (!/^[0-9a-f]{64}$/.test(String(pj.raw_hash ?? "")) || pj.job_id !== pj.raw_hash) {
    fail("回执 manual_paste job_id/raw_hash 不一致");
  }
  if (pj.raw_hash !== m.input_sha256) fail("回执 manual_paste raw_hash 与输入原文哈希不一致");
  if (!pj.captured_at) fail("回执 manual_paste 缺 captured_at");
  if (pj.company_anchor !== "unresolved") fail(`回执 manual_paste company_anchor=${pj.company_anchor}`);
  if ("source_id" in pj || "fetched_at" in pj) fail("回执 manual_paste 不得伪造蓝图旧名 source_id/fetched_at");
  for (const [label, job] of [["preview", pj], ["import", m?.import?.job ?? {}], ["get", m?.get?.job ?? {}]]) {
    if (!("salary_min" in job) || !("salary_max" in job)) {
      fail(`回执 manual_paste.${label} 未知薪资应显式写 salary_min/salary_max=null`);
    }
    if (job.salary_min !== null || job.salary_max !== null) fail(`回执 manual_paste.${label} 未知薪资应 null`);
  }
  if (m?.import?.status !== "ok" || m?.import?.job_id !== pj.job_id) fail("回执 manual_paste.import 未返回同一 job_id");
  const my = r?.acc_a_import_1?.salary_unknown?.job ?? {};
  if (my.salary_text !== null || my.salary_min !== null || my.salary_max !== null) fail("回执面议薪资应 null");
  if (my.company_anchor !== "unresolved") fail("回执面议公司锚应 unresolved");
  if ("source_id" in my || "fetched_at" in my) fail("回执面议不得伪造 source_id/fetched_at");
  const ex = r?.acc_a_import_1?.user_export ?? {};
  const ej = ex?.preview?.job ?? {};
  if (ex?.preview?.status !== "ok" || ej.source !== "linkedin" || ej.capture_mode !== "user_export") {
    fail("回执 user_export preview 不符");
  }
  if (ej.source_job_id !== "3901234567") fail(`回执 user_export source_job_id=${ej.source_job_id}`);
  if (!ej.captured_at) fail("回执 user_export 缺 captured_at");
  for (const [label, job] of [["preview", ej], ["import", ex?.import?.job ?? {}], ["get", ex?.get?.job ?? {}]]) {
    if ("salary_min" in job || "salary_max" in job) {
      fail(`回执 user_export.${label} 未知薪资不应写 salary_min/salary_max 键`);
    }
    if ("source_id" in job || "fetched_at" in job) {
      fail(`回执 user_export.${label} 不得伪造 source_id/fetched_at`);
    }
  }
  if (ex?.import?.status !== "ok" || ex?.import?.job_id !== ej.raw_hash) fail("回执 user_export import job_id 应为 raw_hash");
  if (r?.acc_a_import_1?.batch_export_rejected?.code !== "single_job_only") fail("回执批量导出应拒绝 single_job_only");
  const jx = r?.acc_a_import_1?.json_export_unsupported ?? {};
  if (jx.status !== "rejected" || jx.code !== "invalid_payload"
    || "job" in jx || "jobs" in jx || "draft_id" in jx) {
    fail(`回执 JSON 导出应如实登记 rejected/invalid_payload 且无岗位：${JSON.stringify(jx)}`);
  }
}
function assertErrorReceipt(r) {
  const e = r?.acc_a_import_2 ?? {};
  if (e?.linkedin_official_api?.status !== "degraded" || e.linkedin_official_api?.code !== "auth_required") {
    fail("回执 linkedin official_api 应 degraded/auth_required");
  }
  if (e?.boss_official_api?.status !== "rejected" || e.boss_official_api?.code !== "unlawful_access_mode") {
    fail("回执 boss official_api 应 rejected/unlawful_access_mode");
  }
  for (const mode of ["scrape", "login", "batch"]) {
    const o = e?.reject_unlawful?.[mode];
    if (o?.status !== "rejected" || o?.code !== "unlawful_access_mode") {
      fail(`回执 reject_unlawful(${mode}) 应 rejected/unlawful_access_mode`);
    }
  }
  if (e?.local_mcp_unreachable?.code !== "local_tool_unreachable"
    || e?.local_mcp_jobs_unreachable?.code !== "local_tool_unreachable") {
    fail("回执本地端点不可达应 local_tool_unreachable");
  }
  if ("jobs" in (e?.local_mcp_jobs_unreachable ?? {})) fail("回执 local_mcp_jobs 降级不得带 jobs");
  for (const mode of ["official_api", "local_mcp"]) {
    const o = e?.preview_unsupported_modes?.[mode];
    if (o?.status !== "rejected" || o?.code !== "invalid_payload" || "job" in o) {
      fail(`回执 preview ${mode} 应 rejected 且无 job`);
    }
  }
  if (e.job_rows_after_error_attempts !== 0 || e.draft_rows_after_error_attempts !== 0) {
    fail("回执错误尝试后库内应 0 岗位 0 草稿");
  }
  if (e?.sources_registry?.status !== "ok" || e?.sources_registry?.has_jobs_key !== false) {
    fail("回执来源注册表异常");
  }
}

// ── 真跑兄弟仓 fd-recruitment-mcp + fd-recruitment-bridge（us-a-apply-executor 场景判据） ──
// 实现本体在 fd-recruitment-mcp（云端只存意图 + 一次性确认令牌）与 fd-recruitment-bridge
// （本机执行器：device_id/令牌校验、七键结果信封、出站回传、禁传凭据/简历）；判据不读静态文本：
// 跑两仓关键 pytest 用例 + Python 探针真调生产入口，并核对本 change 带日期回执。
const EXECUTOR_CHANGE = "career-apply-executor-evidence";
// 收尾归档后回执位于 openspec/changes/archive/<date>-<change>/；活跃区优先，其次归档目录。
const EXECUTOR_RECEIPT = (() => {
  const rel = "receipts/apply-executor-2026-12-29.json";
  const active = `openspec/changes/${EXECUTOR_CHANGE}/${rel}`;
  if (existsSync(path.join(ROOT, active))) return active;
  try {
    const dir = readdirSync(path.join(ROOT, "openspec/changes/archive"))
      .find((n) => n === EXECUTOR_CHANGE || n.endsWith(`-${EXECUTOR_CHANGE}`));
    if (dir) {
      const archived = `openspec/changes/archive/${dir}/${rel}`;
      if (existsSync(path.join(ROOT, archived))) return archived;
    }
  } catch { /* archive dir not present yet */ }
  return active;
})();
const EXECUTOR_RECEIPT_DATE = "2026-12-29";
const EXECUTOR_PYTEST = {
  "acc-a-apply-1": {
    mcp: ["tests/test_confirm.py", "tests/test_bridge_endpoints.py", "tests/test_no_plaintext_answers.py", "tests/test_intents.py"],
    bridge: ["tests/test_confirmation.py", "tests/test_boss_command.py", "tests/test_runtime.py", "tests/test_claim_loop.py"],
  },
  "acc-a-apply-2": {
    mcp: ["tests/test_confirm.py", "tests/test_bridge_endpoints.py", "tests/test_intents.py"],
    bridge: ["tests/test_confirmation.py", "tests/test_negatives.py", "tests/test_unknown_result_drill.py"],
  },
};
function recruitmentBridgeRepoRoot() {
  const roots = [
    process.env.FD_RECRUITMENT_BRIDGE_ROOT,
    path.join(process.env.HOME || "", "finddata", "fd-recruitment-bridge"),
    path.join(ROOT, "..", "fd-recruitment-bridge"),
    path.join(ROOT, "..", "..", "fd-recruitment-bridge"),
  ].filter(Boolean);
  for (const root of roots) {
    if (existsSync(path.join(root, "fd_recruitment_bridge", "runtime.py"))
      && existsSync(path.join(root, "tests", "test_confirmation.py"))) {
      return path.resolve(root);
    }
  }
  fail(`未找到兄弟仓 fd-recruitment-bridge（可设 FD_RECRUITMENT_BRIDGE_ROOT；尝试过：${roots.join(", ")}）`);
}
function executorPython(mcpRepo, bridgeRepo) {
  const candidates = [
    process.env.FD_RECRUITMENT_PYTHON,
    process.env.FD_RECRUITMENT_MCP_PYTHON,
    path.join(mcpRepo, ".venv", "bin", "python"),
    path.join(bridgeRepo, ".venv", "bin", "python"),
    "/opt/homebrew/bin/python3",
    "python3",
  ].filter(Boolean);
  const tried = [];
  const pyPath = [mcpRepo, bridgeRepo].join(path.delimiter);
  for (const py of candidates) {
    if (py.includes(path.sep) && !existsSync(py)) continue;
    const probe = spawnSync(py, ["-c", "import pytest, pydantic, yaml, fd_recruitment_mcp, fd_recruitment_bridge; print('ok')"], {
      cwd: ROOT, encoding: "utf8", timeout: 30_000,
      env: { ...process.env, PYTHONPATH: pyPath, PYTHONDONTWRITEBYTECODE: "1" },
    });
    if (probe.status === 0) return py;
    tried.push(`${py}: ${String(probe.stderr ?? probe.stdout ?? probe.error?.message ?? "").trim().slice(0, 120)}`);
  }
  fail(`找不到能跑 fd-recruitment-mcp/bridge 场景的 Python（可设 FD_RECRUITMENT_PYTHON；${tried.join(" | ") || "无候选"}）`);
}
function runExecutorPytest(python, repo, nodeIds, label) {
  const res = spawnSync(python, ["-m", "pytest", ...nodeIds, "-q", "-p", "no:cacheprovider"], {
    cwd: repo, encoding: "utf8", timeout: 180_000, maxBuffer: 8 << 20,
    env: { ...process.env, PYTHONPATH: repo, PYTHONDONTWRITEBYTECODE: "1" },
  });
  if (res.status !== 0) {
    fail(`${label} pytest 失败：${String(res.stderr ?? res.stdout ?? "").trim().split("\n").slice(-3).join(" | ").slice(0, 300)}`);
  }
  return String(res.stdout ?? "").trim().split("\n").pop() ?? "";
}
function runExecutorScenario(scenario) {
  const mcpRepo = recruitmentRepoRoot();
  const bridgeRepo = recruitmentBridgeRepoRoot();
  const python = executorPython(mcpRepo, bridgeRepo);
  const nodeIds = EXECUTOR_PYTEST[scenario];
  if (!nodeIds) fail(`未知场景 ${scenario}`);
  const mcpTestLine = runExecutorPytest(python, mcpRepo, nodeIds.mcp, "fd-recruitment-mcp");
  const bridgeTestLine = runExecutorPytest(python, bridgeRepo, nodeIds.bridge, "fd-recruitment-bridge");
  const probe = spawnSync(python, [
    path.join(ROOT, "scripts", "probe-recruitment-apply-executor.py"),
    "--scenario", scenario, "--mcp-repo", mcpRepo, "--bridge-repo", bridgeRepo,
  ], {
    cwd: ROOT, encoding: "utf8", timeout: 120_000,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
  });
  if (probe.status !== 0) {
    fail(`真跑探针失败（${scenario}）：${String(probe.stderr ?? probe.stdout ?? "").trim().slice(0, 600)}`);
  }
  return { mcpRepo, bridgeRepo, mcpTestLine, bridgeTestLine, probeLine: String(probe.stdout ?? "").trim() };
}
function loadExecutorReceipt() {
  let r;
  try {
    r = JSON.parse(readFileSync(path.join(ROOT, EXECUTOR_RECEIPT), "utf8"));
  } catch (err) {
    fail(`回执读不出 ${EXECUTOR_RECEIPT}：${err?.message ?? err}`);
  }
  if (r?.schema !== "career-apply-executor-receipt/v1") fail(`回执 schema=${r?.schema}`);
  if (r?.story !== "us-a-apply-executor") fail(`回执 story=${r?.story}`);
  if (r?.date !== EXECUTOR_RECEIPT_DATE) fail(`回执 date=${r?.date}`);
  if (!String(r?.captured_at ?? "").startsWith(EXECUTOR_RECEIPT_DATE)) fail(`回执 captured_at=${r?.captured_at}`);
  for (const [name, files] of [
    ["fd-recruitment-mcp", ["fd_recruitment_mcp/server.py", "fd_recruitment_mcp/intents.py",
      "fd_recruitment_mcp/confirmation.py", "fd_recruitment_mcp/store.py", "fd_recruitment_mcp/models.py"]],
    ["fd-recruitment-bridge", ["fd_recruitment_bridge/runtime.py", "fd_recruitment_bridge/confirmation.py",
      "fd_recruitment_bridge/adapters.py", "fd_recruitment_bridge/cloud.py", "fd_recruitment_bridge/cli.py"]],
  ]) {
    const s = r?.subjects?.[name];
    if (s?.repo !== name) fail(`回执 subject ${name}.repo=${s?.repo}`);
    if (!/^[0-9a-f]{40}$/.test(String(s?.commit ?? ""))) fail(`回执缺 ${name} 提交号`);
    if (!s?.commit_date) fail(`回执缺 ${name} commit_date`);
    for (const f of files) {
      if (!/^[0-9a-f]{64}$/.test(String(s?.file_hashes?.[f] ?? ""))) fail(`回执缺 ${name} ${f} 指纹`);
    }
  }
  if (!Array.isArray(r?.scenarios) || !r.scenarios.includes("acc-a-apply-1")
    || !r.scenarios.includes("acc-a-apply-2")) {
    fail(`回执 scenarios=${JSON.stringify(r?.scenarios)}`);
  }
  if (!Array.isArray(r?.honest_boundaries) || r.honest_boundaries.length === 0
    || !r.honest_boundaries.some((s) => String(s).includes("verify_token"))) {
    fail("回执缺诚实边界（verify_token 接线口径）");
  }
  return r;
}
function assertExecutorReceipt1(r) {
  const a = r?.acc_a_apply_1 ?? {};
  const dv = a.device_verification ?? {};
  if (dv.device_token_verified !== true || dv.wrong_device_token_rejected !== true
    || dv.device_bound_claim !== true || dv.other_device_claim_empty !== true
    || dv.device_token_not_persisted !== true) {
    fail(`回执 device_verification 不符：${JSON.stringify(dv)}`);
  }
  const ct = a.confirmation_token ?? {};
  if (ct.issued_device_bound !== true || ct.payload_hash_bound !== true || ct.intent_id_bound !== true
    || ct.jti_present !== true || ct.exp_present !== true || ct.expires_in_sec !== 300) {
    fail(`回执 confirmation_token 声明不符：${JSON.stringify(ct)}`);
  }
  if (ct.mcp_reuse_rejected !== "confirmation_reused" || ct.bridge_reuse_rejected !== "confirmation_reused"
    || ct.payload_tamper_rejected !== "confirmation_invalid"
    || ct.executor_missing_token_rejected !== "confirmation_invalid"
    || ct.executor_device_mismatch_rejected !== "device_mismatch"
    || ct.executor_payload_mismatch_rejected !== "confirmation_invalid") {
    fail(`回执一次性令牌/执行器拒绝码不符：${JSON.stringify(ct)}`);
  }
  const forbidden = a.forbidden_intake_fields ?? {};
  for (const k of ["cookie", "password", "resume_file", "resume_content", "payload_password"]) {
    if (forbidden[k] !== "forbidden_intake_field") fail(`回执禁传字段 ${k}=${forbidden[k]}`);
  }
  const np = a.no_inbound_port ?? {};
  if (np.socket_bind_calls !== 0 || np.socket_listen_calls !== 0
    || !Array.isArray(np.static_listen_constructs) || np.static_listen_constructs.length !== 0) {
    fail(`回执入站端口断言不符：${JSON.stringify(np)}`);
  }
  const clean = a.no_credential_or_resume_upload ?? {};
  if (clean.cloud_visible_clean !== true || clean.sqlite_clean !== true || clean.local_log_clean !== true) {
    fail(`回执凭据/简历泄露断言不符：${JSON.stringify(clean)}`);
  }
  const re = a.result_envelope ?? {};
  if (re.key_count !== 7 || JSON.stringify(re.keys) !== JSON.stringify([
    "error_code", "evidence_hash", "executed_at", "lease_id", "outcome", "source_tool", "source_tool_version",
  ]) || re.outcome !== "submitted" || re.source_tool !== "boss" || re.lease_id_matches_claim !== true
    || re.reports_uploaded !== 1 || re.exit_code !== 0) {
    fail(`回执七键结果信封不符：${JSON.stringify(re)}`);
  }
  const cl = a.cloud_landing ?? {};
  if (cl.state !== "succeeded" || cl.outcome !== "submitted" || cl.event_outcome !== "submitted"
    || cl.event_verification_required !== 0 || cl.event_evidence_hash_matches !== true) {
    fail(`回执云端落库不符：${JSON.stringify(cl)}`);
  }
}
function assertExecutorReceipt2(r) {
  const a = r?.acc_a_apply_2 ?? {};
  const u = a.unconfirmed ?? {};
  if (u.state_after_create !== "awaiting_confirmation" || u.claim_next_before_confirm !== "empty"
    || u.direct_claim_code !== "invalid_transition" || u.confirm_without_risk_ack !== "risk_not_acknowledged"
    || u.confirm_wrong_payload_hash !== "confirmation_invalid" || u.state_stays_awaiting_confirmation !== true) {
    fail(`回执未确认意图拒绝不符：${JSON.stringify(u)}`);
  }
  const em = u.execute_missing_token ?? {};
  if (em.outcome !== "failed" || em.error_code !== "confirmation_invalid"
    || em.missing_field !== "confirmation_token" || em.key_count !== 7 || em.runner_calls !== 0) {
    fail(`回执缺令牌执行拒绝不符：${JSON.stringify(em)}`);
  }
  const et = a.expired_token ?? {};
  if (et.mcp_verify_code !== "confirmation_expired" || et.bridge_verify_code !== "confirmation_expired"
    || et.tampered_payload_code !== "confirmation_invalid" || et.wrong_device_code !== "confirmation_invalid"
    || et.reused_token_code !== "confirmation_reused"
    || typeof et.executor_runtime_calls_verify_token !== "boolean") {
    fail(`回执令牌过期/负例不符：${JSON.stringify(et)}`);
  }
  const un = a.unknown ?? {};
  if (un.exit_code !== 0 || un.apply_calls !== 1 || un.reports_uploaded !== 1 || un.result_key_count !== 7
    || un.result_outcome !== "unknown" || un.result_error_code !== "ACTION_UNCONFIRMED"
    || un.cloud_state !== "unknown" || un.cloud_outcome !== "unknown"
    || un.cloud_error_code !== "ACTION_UNCONFIRMED" || un.event_verification_required !== 1
    || un.claim_after_unknown !== "empty" || un.lease_expire_requeued !== 0
    || un.finish_again_code !== "invalid_transition" || un.recreate_same_job_code !== "duplicate_intent"
    || un.result_state_unknown !== "unknown" || un.result_state_unknown_string !== "unknown"
    || un.page_unknown_copy !== true || un.page_auto_retry_false !== true
    || un.page_unknown_no_resend !== true) {
    fail(`回执 unknown 人工核对/不自动重试不符：${JSON.stringify(un)}`);
  }
}

// ── us-a-apply-executor 5 条诚实边界（tasks 3.1-3.5）：把「未做」固化成判据，漂移或声称闭合即报红 ──
// 3.1 执行器 execute_intent 未接线 verify_token（设计 D5 遗留，回执 + 兄弟仓 runtime.py 双证）
// 3.2 「拒绝并回报缺失项」= 七键结果信封 error_code=confirmation_invalid，无独立 missing[] 字段
// 3.3 intents.create 与 claim/确认令牌的 payload_hash 序列化口径不同（各自闭环）
// 3.4 兄弟仓提交/关键文件 sha256/工作树状态与带日期回执一致（mcp 未跟踪条目仅 harness 的 .facet*）
// 3.5 蓝图故事 status 保持 draft、links.changes 已登记、验收正文未被改动
const EXECUTOR_STORY_ID = "us-a-apply-executor";
const EXECUTOR_BLUEPRINT = "product-blueprints/career.yaml";
const EXECUTOR_FROZEN_ACCEPTANCE = Object.freeze([
  {
    id: "acc-a-apply-1",
    given: "一条已确认的投递意图",
    when: "执行器领取并执行",
    // biome-ignore lint/suspicious/noThenProperty: Given/When/Then scenario schema uses key "then"
    then: "校验 device_id 与一次性令牌；不开入站端口；不上传 Cookie/密码/简历；结果七键信封",
  },
  {
    id: "acc-a-apply-2",
    given: "意图未经人确认或令牌过期",
    when: "尝试执行",
    // biome-ignore lint/suspicious/noThenProperty: Given/When/Then scenario schema uses key "then"
    then: "拒绝并回报缺失项；unknown 要求人工核对，不自动重试",
  },
]);
function loadExecutorBlueprint() {
  return loadYaml(read(EXECUTOR_BLUEPRINT));
}
function executorGit(repo, args) {
  const candidates = ["/usr/bin/git", "/opt/homebrew/bin/git", "/usr/local/bin/git", "git"];
  let lastErr = null;
  for (const bin of candidates) {
    try {
      return execFileSync(bin, ["-C", repo, ...args], {
        encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "pipe"],
      }).trim();
    } catch (e) {
      lastErr = e;
      if (e?.status !== undefined && e?.status !== null) break;
    }
  }
  fail(`git ${args.join(" ")} 在 ${repo} 失败：${String(lastErr?.stderr ?? lastErr?.message ?? "").trim().slice(0, 200)}`);
}
function executorBoundaryError(receipt, live, blueprint = loadExecutorBlueprint()) {
  // 3.1 执行器 execute_intent 未接线 verify_token：回执字段必须 false 且与兄弟仓源码实读一致。
  const et = receipt?.acc_a_apply_2?.expired_token ?? {};
  if (et.executor_runtime_calls_verify_token !== false) {
    return `3.1 回执 executor_runtime_calls_verify_token=${JSON.stringify(et.executor_runtime_calls_verify_token)}（应为 false：bridge execute_intent 未接线 verify_token，D5 遗留；上游若已接线须重采集回执并更新边界）`;
  }
  const runtimeSrc = readFileSync(path.join(live.bridgeRepo, "fd_recruitment_bridge", "runtime.py"), "utf8");
  if (runtimeSrc.includes("verify_token")) {
    return "3.1 兄弟仓 runtime.py 出现 verify_token（上游可能已闭合 D5 遗留）；须重采集带日期回执并同步更新边界，不得静默通过";
  }
  for (const [repoName, repoRoot, rel] of [
    ["fd-recruitment-mcp", live.mcpRepo, "fd_recruitment_mcp/confirmation.py"],
    ["fd-recruitment-bridge", live.bridgeRepo, "fd_recruitment_bridge/confirmation.py"],
  ]) {
    if (!readFileSync(path.join(repoRoot, rel), "utf8").includes("def verify_token(")) {
      return `3.1 ${repoName} ${rel} 缺 verify_token 实现（「两端均实现 verify_token」口径漂移）`;
    }
  }

  // 3.2 缺项回报 = 七键信封错误码，无独立 missing[] 字段。
  const em = receipt?.acc_a_apply_2?.unconfirmed?.execute_missing_token ?? {};
  if (em.outcome !== "failed" || em.error_code !== "confirmation_invalid"
    || em.missing_field !== "confirmation_token" || em.key_count !== 7 || em.runner_calls !== 0
    || "missing" in em || "missing_fields" in em) {
    return `3.2 缺令牌执行回报口径漂移：${JSON.stringify(em)}（应为七键信封 error_code=confirmation_invalid + missing_field=confirmation_token，无独立 missing[]）`;
  }
  const boundaries = Array.isArray(receipt?.honest_boundaries) ? receipt.honest_boundaries : [];
  const hasBoundary = (needle) => boundaries.some((s) => String(s).includes(needle));
  if (boundaries.length < 4 || !hasBoundary("verify_token") || !hasBoundary("没有独立 missing[] 字段")
    || !hasBoundary("payload_hash 使用带空格 JSON") || !hasBoundary("autoRetry=false")) {
    return `3.2 回执 honest_boundaries 口径缺失/漂移（应至少 4 条：verify_token / 无独立 missing[] / payload_hash 两口径 / autoRetry=false；实得 ${boundaries.length} 条）`;
  }

  // 3.3 intents.create 与 claim/确认令牌的 payload_hash 序列化口径不同（各自闭环）。
  const phs = receipt?.acc_a_apply_1?.payload_hash_serialization ?? {};
  for (const key of ["create_hash_equals_spaced_json", "claim_hash_equals_compact_json",
    "create_differs_from_claim", "confirm_uses_create_hash", "token_bound_to_claim_hash"]) {
    if (phs[key] !== true) {
      return `3.3 回执 payload_hash_serialization.${key}=${JSON.stringify(phs[key])}（两口径差异边界漂移或缺失；须重采集回执并更新边界）`;
    }
  }

  // 3.4 兄弟仓提交 / 关键文件 sha256 / 工作树状态与回执一致；mcp 未跟踪条目仅 harness 的 .facet*。
  for (const [name, repo] of [["fd-recruitment-mcp", live.mcpRepo], ["fd-recruitment-bridge", live.bridgeRepo]]) {
    const s = receipt?.subjects?.[name] ?? {};
    const head = executorGit(repo, ["rev-parse", "HEAD"]);
    if (head !== s.commit) {
      return `3.4 ${name} 当前 HEAD ${head} ≠ 回执提交 ${s.commit}（兄弟仓已变化，须重采集带日期回执）`;
    }
    for (const [rel, hash] of Object.entries(s.file_hashes ?? {})) {
      const liveHash = createHash("sha256").update(readFileSync(path.join(repo, rel))).digest("hex");
      if (liveHash !== hash) {
        return `3.4 ${name} ${rel} sha256 与回执不一致（live=${liveHash.slice(0, 12)}… 回执=${String(hash).slice(0, 12)}…）`;
      }
    }
    const porcelain = executorGit(repo, ["status", "--porcelain"]);
    const dirty = porcelain !== "";
    if (dirty === Boolean(s.worktree_clean)) {
      return `3.4 ${name} 工作树状态与回执 worktree_clean=${s.worktree_clean} 不一致（live dirty=${dirty}）`;
    }
    if (dirty) {
      const stray = porcelain.split("\n").filter(Boolean).filter((l) => !/^\?\? \.facet/.test(l));
      if (stray.length) {
        return `3.4 ${name} 工作树出现非 .facet* 未跟踪/改动条目：${stray.join(" | ")}`;
      }
    }
  }

  // 3.5 故事 status 保持 draft、links.changes 已登记、验收正文未改。
  const st = (blueprint?.user_stories ?? []).find((s) => s?.id === EXECUTOR_STORY_ID);
  if (!st) return `3.5 ${EXECUTOR_BLUEPRINT} 缺故事 ${EXECUTOR_STORY_ID}`;
  if (st.status !== "draft") {
    return `3.5 故事 ${EXECUTOR_STORY_ID}.status=${st.status}（本 change 不改故事状态，应保持 draft；verified 由 Tide gate/verdict 结算）`;
  }
  if (!(st.links?.changes ?? []).map(String).includes(EXECUTOR_CHANGE)) {
    return `3.5 故事 ${EXECUTOR_STORY_ID}.links.changes 未登记 ${EXECUTOR_CHANGE}`;
  }
  const accById = Object.fromEntries((st.acceptance ?? []).map((a) => [String(a?.id ?? ""), a]));
  for (const exp of EXECUTOR_FROZEN_ACCEPTANCE) {
    const got = accById[exp.id];
    if (!got) return `3.5 故事 ${EXECUTOR_STORY_ID} 缺验收场景 ${exp.id}`;
    for (const k of ["given", "when", "then"]) {
      if (String(got[k] ?? "") !== exp[k]) {
        return `3.5 蓝图验收正文 ${exp.id}.${k} 被改：${JSON.stringify(got[k])}`;
      }
    }
  }
  return null;
}
function checkExecutorHonestBoundaries(receipt, live) {
  const bp = loadExecutorBlueprint();
  const err = executorBoundaryError(receipt, live, bp);
  if (err) fail(err);

  // 负例自证：每条边界被改写/声称闭合时必须报红
  const bad = (label, mutate) => {
    const [r, l, b] = structuredClone([receipt, { ...live }, bp]);
    mutate(r, l, b);
    if (!executorBoundaryError(r, l, b)) fail(`诚实边界负例自证失败（应报红却通过）：${label}`);
  };
  bad("3.1 回执声称执行器已调用 verify_token", (r) => {
    r.acc_a_apply_2.expired_token.executor_runtime_calls_verify_token = true;
  });
  bad("3.2 缺令牌回报缺 missing_field", (r) => {
    delete r.acc_a_apply_2.unconfirmed.execute_missing_token.missing_field;
  });
  bad("3.2 缺令牌回报出现独立 missing[] 字段", (r) => {
    r.acc_a_apply_2.unconfirmed.execute_missing_token.missing = [];
  });
  bad("3.3 create/claim payload_hash 声称同口径", (r) => {
    r.acc_a_apply_1.payload_hash_serialization.create_differs_from_claim = false;
  });
  bad("3.4 兄弟仓文件指纹与回执不一致", (r) => {
    r.subjects["fd-recruitment-mcp"].file_hashes["fd_recruitment_mcp/server.py"] = "0".repeat(64);
  });
  bad("3.4 工作树干净状态与回执不一致", (r) => {
    r.subjects["fd-recruitment-bridge"].worktree_clean = false;
  });
  bad("3.5 故事被改成 verified", (_r, _l, b) => {
    b.user_stories.find((s) => s.id === EXECUTOR_STORY_ID).status = "verified";
  });
  bad("3.5 蓝图验收正文被改", (_r, _l, b) => {
    const s = b.user_stories.find((x) => x.id === EXECUTOR_STORY_ID);
    // biome-ignore lint/suspicious/noThenProperty: Given/When/Then scenario schema uses key "then"
    s.acceptance[0].then = "改了验收正文";
  });
  return `${receipt?.honest_boundaries?.length ?? 0} 条 honest_boundaries + 回执/源码/蓝图三源锁定 + 8 条负例自证`;
}

// ── us-h-recruiter-decide-bid：招聘方审议价书与试作并结构化拍板（真跑 bid-review CLI） ──
const BID_CLI = path.join(ROOT, "scripts", "bid-review.mjs");
const BID_NOW = "2026-12-28T06:00:00.000Z";
const BID_COMMITMENT_ID = "cm-bid-20261228";
const BID_COMMITMENT = Object.freeze({
  id: BID_COMMITMENT_ID,
  deliver: ["交付一份可复跑审计报告", "复跑命令 exit 0"],
  refuse: ["不代签承诺", "不修改判据"],
  criteria: [
    {
      criterion: "report-landed",
      version: 1,
      kind: "report-landed",
      statement: "审计报告落盘且可读",
      counterCase: "只有口头结论没有报告",
    },
    {
      criterion: "tests-pass",
      version: 1,
      kind: "tests-pass",
      statement: "复跑命令 exit 0",
      counterCase: "命令缺失或复跑失败",
    },
  ],
  deadline: "2027-01-31T00:00:00.000Z",
  atRisk: 200,
});
function runBidCli(args) {
  const res = spawnSync(process.execPath, [BID_CLI, ...args], { cwd: ROOT, encoding: "utf8", timeout: 60_000 });
  let json = null;
  try {
    json = JSON.parse(res.stdout);
  } catch {
    /* 人读面 */
  }
  let error = null;
  try {
    error = JSON.parse(res.stderr)?.error ?? null;
  } catch {
    /* 非 JSON 错误 */
  }
  return { status: res.status, stdout: res.stdout, stderr: res.stderr, json, error };
}
// 候选方提交的试作结果（含交付物与可复跑命令/路径；竞价书按约定结构携带试作结果作为审阅输入）。
function bidTrial(tag) {
  return {
    ok: true,
    status: "delivered",
    commitmentId: BID_COMMITMENT_ID,
    criteriaVersion: "v1",
    boundaryId: `tb-bid-${tag}`,
    stopPoint: "做到可评审草稿与复跑命令为止，不做部署与对外发布",
    deliverables: [
      {
        id: "d1",
        title: "竞品调研摘要（1 页）",
        evidence: [{ command: 'node -e "process.exit(0)"', path: "report/summary.md", exitCode: 0 }],
      },
      {
        id: "d2",
        title: "可复跑的数据清洗脚本",
        evidence: [{ command: 'node -e "process.exit(0)"', path: "scripts/clean.mjs", exitCode: 0 }],
      },
    ],
    producedAt: "2026-12-28T02:30:00.000Z",
  };
}
function bidBase(overrides = {}) {
  return {
    id: "bid-wang-001",
    commitmentId: BID_COMMITMENT_ID,
    bidder: "candidate-wang",
    criteriaVersion: "v1",
    criterionVersions: { "report-landed": 1, "tests-pass": 1 },
    amount: 28000,
    currency: "CNY",
    note: "两周内交付并接受第三方复跑",
    submittedAt: "2026-12-27T10:00:00.000Z",
    ...overrides,
  };
}

// ── 真跑仓内试作交付 CLI（us-a-trial-produce 场景判据） ──
// 实现本体在本仓 lib/trial-produce.js + scripts/trial-produce.mjs；判据不读静态文本：
// 真跑 CLI 走完 三件套确认 → 边界内交付（落盘+证据命令）→ 越界拒绝 → 提交入本地履约记录 → 陈旧扫描。
const TRIAL_CLI = path.join(ROOT, "scripts", "trial-produce.mjs");
const TRIAL_NOW = "2026-12-28T02:30:00.000Z";
const TRIAL_BOUNDARY = Object.freeze({
  commitmentId: "cm-trial-20261228",
  criteriaVersion: "v1",
  deliverables: [
    { id: "d1", title: "竞品调研摘要（1 页）" },
    { id: "d2", title: "可复跑的数据清洗脚本" },
  ],
  stopPoint: "做到可评审草稿与复跑命令为止，不做部署与对外发布",
  paid: { paid: false, note: "双方确认本次试作为无偿能力展示" },
  consent: {
    ownership: "试作成果归候选方所有",
    usage: "仅用于本次招聘评估",
    confirmedBy: ["seeker", "counterparty"],
    confirmedAt: "2026-12-28T01:30:00.000Z",
  },
});
const TRIAL_OUTPUTS = Object.freeze({
  d1: { content: "# 竞品调研摘要\n\n结论：……\n", path: "report/summary.md", command: 'node -e "process.exit(0)"' },
  d2: { content: "console.log('clean')\n", path: "scripts/clean.mjs", command: 'node -e "process.exit(0)"' },
});
const trialSha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");
function runTrialCli(args) {
  const res = spawnSync(process.execPath, [TRIAL_CLI, ...args], { cwd: ROOT, encoding: "utf8", timeout: 60_000 });
  let json = null;
  try {
    json = JSON.parse(res.stdout);
  } catch {
    /* 人读面 */
  }
  return { status: res.status, stdout: res.stdout, stderr: res.stderr, json };
}
function trialProduce(dir, { boundary = TRIAL_BOUNDARY, outputs = TRIAL_OUTPUTS, request = null, tag = "ok" } = {}) {
  const boundaryFile = path.join(dir, `boundary-${tag}.json`);
  const outputsFile = path.join(dir, `outputs-${tag}.json`);
  writeFileSync(boundaryFile, JSON.stringify(boundary));
  writeFileSync(outputsFile, JSON.stringify(outputs));
  const outDir = path.join(dir, `out-${tag}`);
  const args = ["produce", "--boundary", boundaryFile, "--outputs", outputsFile, "--out-dir", outDir, "--now", TRIAL_NOW, "--json"];
  if (request) {
    const requestFile = path.join(dir, `request-${tag}.json`);
    writeFileSync(requestFile, JSON.stringify(request));
    args.push("--request", requestFile);
  }
  const res = runTrialCli(args);
  return { ...res, outDir };
}

// ── 真跑仓内试作边界拍板 CLI（us-h-seeker-approve-trial 场景判据） ──
// 实现本体在本仓 lib/trial-approval.js + scripts/trial-approval.mjs；判据不读静态文本：
// 真跑 CLI 走完 对方发起→求职者审核三件套并拍板→开工门禁→缺项回报→追加范围重立三件套。
const TRIAL_APPROVAL_CLI = path.join(ROOT, "scripts", "trial-approval.mjs");
const TRIAL_APPROVAL_NOW = "2026-12-29T05:30:00.000Z";
const TRIAL_APPROVAL_SEEKER = "求职者·李雷";
const TRIAL_APPROVAL_COUNTERPARTY = "招聘方·星火科技";
const TRIAL_APPROVAL_PROPOSAL = Object.freeze({
  commitmentId: "cm-trial-20261228",
  criteriaVersion: "v1",
  seeker: TRIAL_APPROVAL_SEEKER,
  counterparty: TRIAL_APPROVAL_COUNTERPARTY,
  deliverables: [
    { id: "d1", title: "竞品调研摘要（1 页）" },
    { id: "d2", title: "可复跑的数据清洗脚本" },
  ],
  stopPoint: "做到可评审草稿与复跑命令为止，不做部署与对外发布",
  paid: { paid: false, note: "双方确认本次试作为无偿能力展示" },
  consent: {
    ownership: "试作成果归候选方所有",
    usage: "仅用于本次招聘评估",
    confirmedBy: [TRIAL_APPROVAL_SEEKER, TRIAL_APPROVAL_COUNTERPARTY],
    confirmedAt: "2026-12-29T05:00:00.000Z",
  },
  seekerApproval: { approved: true, at: "2026-12-29T05:10:00.000Z" },
});
function runTrialApprovalCli(args) {
  const res = spawnSync(process.execPath, [TRIAL_APPROVAL_CLI, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 60_000,
  });
  let json = null;
  try {
    json = JSON.parse(res.stdout);
  } catch {
    /* 人读面 */
  }
  return { status: res.status, stdout: res.stdout, stderr: res.stderr, json };
}
const cloneTrialProposal = () => JSON.parse(JSON.stringify(TRIAL_APPROVAL_PROPOSAL));

// ── 真跑仓内简历草稿 CLI（us-a-resume-draft 场景判据） ──
// 实现本体在本仓 lib/resume-draft.js + scripts/resume-draft.mjs；判据不读静态文本：
// 真跑 CLI 走完 已确认素材过滤 → JD 关键词重排 → 每段挂素材 id → 待补充清单 → 独立文件不覆盖旧版。
const RESUME_CLI = path.join(ROOT, "scripts", "resume-draft.mjs");
const RESUME_NOW = "2026-12-29T02:00:00.000Z";
function resumeMaterials() {
  return {
    schema: "resume-materials/v1",
    materials: [
      {
        id: "mat-profile-1",
        kind: "profile",
        confirmed: true,
        name: "张三",
        phone: "13800000000",
        email: "zhang@example.com",
        city: "深圳",
        source: "用户原话：我叫张三，在深圳",
      },
      {
        id: "mat-exp-1",
        kind: "experience",
        confirmed: true,
        company: "某支付公司",
        role: "后端工程师",
        period: "2021-2024",
        bullets: [
          "维护订单后台日常需求",
          "主导交易系统重构，使用 Node.js 与 PostgreSQL，支撑高并发场景",
          "设计分布式任务调度，优化数据库查询性能",
        ],
        source: "用户原话：我在某支付公司做后端，主导了交易系统重构，系统扛高并发",
      },
      {
        id: "mat-exp-2",
        kind: "experience",
        confirmed: true,
        company: "某电商公司",
        role: "后端开发",
        period: "2019-2021",
        bullets: ["开发商品管理接口，使用 Node.js"],
        source: "用户原话：之前在电商公司写 Node.js 接口",
      },
      {
        id: "mat-project-1",
        kind: "project",
        confirmed: true,
        name: "简历副驾",
        role: "核心开发",
        period: "2024",
        bullets: ["用 TypeScript 实现关键词匹配与出处标注"],
        source: "用户原话：做过一个简历副驾",
      },
      {
        id: "mat-skill-1",
        kind: "skill",
        confirmed: true,
        name: "技术栈",
        items: ["Docker", "PostgreSQL", "Node.js", "TypeScript"],
        source: "用户原话：我会 Node.js、TypeScript、PostgreSQL、Docker",
      },
      {
        id: "mat-edu-1",
        kind: "education",
        confirmed: true,
        school: "某某大学",
        major: "计算机科学",
        degree: "本科",
        period: "2015-2019",
        source: "用户原话：本科计算机",
      },
      {
        id: "mat-unconf-1",
        kind: "experience",
        confirmed: false,
        company: "某未确认大厂",
        role: "架构师",
        bullets: ["精通 Kubernetes 与数据治理（未确认，不得写入）"],
        source: "用户还没确认这段",
      },
      {
        id: "mat-deleted-1",
        kind: "experience",
        confirmed: true,
        deleted: true,
        company: "已删除公司",
        bullets: ["已删除的段落不得再现"],
      },
    ],
  };
}
function runResumeCli(args) {
  const res = spawnSync(process.execPath, [RESUME_CLI, ...args], { cwd: ROOT, encoding: "utf8", timeout: 60_000 });
  let json = null;
  try {
    json = JSON.parse(res.stdout);
  } catch {
    /* 人读面 */
  }
  return { status: res.status, stdout: res.stdout, stderr: res.stderr, json };
}
function resumeCliDraft(dir, { tag, jd, name, extraArgs = [] }) {
  const materialsFile = path.join(dir, "materials.json");
  const jdFile = path.join(dir, `jd-${tag}.json`);
  const outDir = path.join(dir, `out-${tag}`);
  writeFileSync(materialsFile, JSON.stringify(resumeMaterials()));
  writeFileSync(jdFile, JSON.stringify(jd));
  const res = runResumeCli([
    "draft", "--materials", materialsFile, "--jd", jdFile, "--out-dir", outDir,
    "--name", name, "--now", RESUME_NOW, "--json", ...extraArgs,
  ]);
  return { ...res, outDir, materialsFile, jdFile };
}

const ORG_CLI = path.join(ROOT, "scripts", "org-channels.mjs");
const ORG_NOW = "2026-12-28T04:00:00.000Z";
const ORG_CALIBER = Object.freeze({
  schema: "city-caliber/v1",
  city: "深圳",
  asOf: "2026-12-28",
  currency: "CNY",
  period: "month",
  basis: "gross",
  occupations: {
    后端工程师: { salary: { p50: 26000, p75: 32000 } },
    交付架构师: { salary: { p50: 35000, p75: 42000 } },
  },
});
const ORG_PLAN = Object.freeze({
  org: "寻数科技",
  city: "深圳",
  asOf: "2026-12-28",
  positions: [
    { id: "pos-backend", title: "后端工程师", nature: "standard", headcount: 2 },
    { id: "pos-architect", title: "交付架构师", nature: "verifiable-delivery", headcount: 1 },
  ],
});
const ORG_SEARCH_ROWS = Object.freeze([
  { jobName: "后端工程师", cityName: "深圳", jobSalary: "20-30K", brandName: "甲公司" },
  { jobName: "后端工程师", cityName: "深圳", jobSalary: "24-30K", brandName: "乙公司" },
  { jobName: "后端工程师", cityName: "上海", jobSalary: "40-50K", brandName: "丙公司" },
  { jobName: "交付架构师", cityName: "深圳", jobSalary: "30-40K", brandName: "甲公司" },
]);
const ORG_COMMITMENT_ROWS = Object.freeze([
  {
    id: "cm-obs-1",
    title: "后端工程师",
    city: "深圳",
    compensation: { min: 24000, max: 28000, currency: "CNY", period: "month" },
    verdict: "pass",
  },
  {
    id: "cm-obs-2",
    title: "交付架构师",
    city: "深圳",
    compensation: { min: 34000, max: 38000, currency: "CNY", period: "month" },
    verdict: "pass",
  },
  {
    id: "cm-obs-3",
    title: "交付架构师",
    city: "上海",
    compensation: { min: 50000, max: 60000, currency: "CNY", period: "month" },
    verdict: "pass",
  },
]);
const ORG_CONTRACT = Object.freeze({
  orgId: "org-xunshu",
  capability: "commitment-market-audit",
  title: "承诺市场判据审计",
  deliver: ["判据审计报告（含逐条反例与复跑命令）"],
  refuse: ["不代签承诺", "不修改判据"],
  criteria: [
    {
      criterion: "audit-report-landed",
      kind: "report-landed",
      statement: "报告落盘且含逐条 counterCase",
      counterCase: "只有结论没有反例清单",
    },
    {
      criterion: "rerun-passed",
      kind: "tests-pass",
      statement: "复跑命令 exit 0",
      counterCase: "复跑失败或命令缺失",
    },
  ],
  deadline: "2027-01-31T00:00:00Z",
  atRisk: 200,
});
const ORG_FULFILL = Object.freeze({
  state: "pass",
  verdictBy: "judge-li",
  evidence: [{ ref: "file:reports/audit.md", sha256: "a".repeat(64) }],
  decidedAt: "2026-12-28T10:00:00.000Z",
});
function runOrgCli(args) {
  const res = spawnSync(process.execPath, [ORG_CLI, ...args], { cwd: ROOT, encoding: "utf8", timeout: 60_000 });
  let json = null;
  try {
    json = JSON.parse(res.stdout);
  } catch {
    /* 人读面 */
  }
  let error = null;
  try {
    error = JSON.parse(res.stderr)?.error ?? null;
  } catch {
    /* 非 JSON 错误 */
  }
  return { status: res.status, stdout: res.stdout, stderr: res.stderr, json, error };
}

// ── 真跑招聘方立可裁承诺 CLI（us-h-recruiter-write-commitment 场景判据） ──
// 实现本体在本仓 lib/recruiter-commitment.js + scripts/recruiter-commitment.mjs；
// 判据真跑 CLI 走完 逐条编辑正反面 → 审定（counterCase/期限/在险额）→ 立契 →
// 发出后改判据被拒（老承诺带原判据与裁决留存）→ 重新立契。
const RECRUITER_CLI = path.join(ROOT, "scripts", "recruiter-commitment.mjs");
const RECRUITER_NOW = "2026-12-28T08:00:00.000Z";
const RECRUITER_LATER = "2026-12-28T09:00:00.000Z";
const RECRUITER_DRAFT = Object.freeze({
  deliver: ["初稿：交付岗位说明书", "初稿：交付评审摘要"],
  refuse: ["初稿：不代签劳动合同", "初稿：不做未列入范围的部署"],
  criteria: [
    {
      criterion: "deliverable-landed",
      kind: "artifact-landed",
      statement: "交付物落盘并可复跑",
      counterCase: "只有口头承诺没有落盘交付物",
    },
    {
      criterion: "rerun-passed",
      kind: "tests-pass",
      statement: "复跑命令 exit 0",
      counterCase: "复跑失败或命令缺失",
    },
  ],
  deadline: "2027-02-15T00:00:00Z",
  atRisk: 300,
  executorKind: "recruiter-with-agents",
});
const cloneRecruiterDraft = () => JSON.parse(JSON.stringify(RECRUITER_DRAFT));
function runRecruiterCli(args) {
  const res = spawnSync(process.execPath, [RECRUITER_CLI, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 60_000,
  });
  let json = null;
  try {
    json = JSON.parse(res.stdout);
  } catch {
    /* 人读面 */
  }
  let error = null;
  try {
    error = JSON.parse(res.stderr)?.error ?? null;
  } catch {
    /* 非 JSON 错误 */
  }
  return { status: res.status, stdout: res.stdout, stderr: res.stderr, json, error };
}

const CHECKS = {
  "us-h-seeker-choose-path.acc-h-path-1": () => {
    const r = skill("jobseeker-router");
    if (!/筛岗|search/.test(r)) fail("router 未提筛岗通道");
    // 2026-12-17 实测：router 目前只声明传统通道，竞契路径尚未接入——
    // 这是如实红（蓝图目标是两条路，现状只有一条）。
    if (!/承诺|竞契|commit/.test(r)) fail("router 未提竞契升级路径（现状只有传统通道——能力缺口）");
    return "router 声明传统通道 + 竞契升级";
  },
  "us-h-seeker-choose-path.acc-h-path-2": () => {
    const r = skill("jobseeker-router");
    if (!/两条|选择|阶段/.test(r)) fail("router 未声明按阶段分流");
    return "router 按阶段分流";
  },
  "us-h-seeker-confirm-shortlist.acc-h-shortlist-1": () => {
    const j = skill("boss-job-search");
    for (const f of ["薪资|salary", "经验|experience", "地点|location"]) {
      if (!new RegExp(f.split("|")[0], "i").test(j)) fail(`job-search 未声明 ${f}`);
    }
    return "短名单字段齐";
  },
  "us-h-seeker-confirm-shortlist.acc-h-shortlist-2": () => {
    const r = skill("jobseeker-router");
    if (!/标注|确认|聊\/弃/.test(r)) fail("router 未声明标注语义");
    return "标注/确认语义在";
  },
  "us-h-seeker-approve-outreach.acc-h-outreach-1": () => {
    const g = skill("boss-greet-outreach");
    if (!/开场白|草稿|过目/.test(g)) fail("greet 未声明先出草稿");
    if (!/确认/.test(g)) fail("greet 未声明确认门");
    return "草稿→确认→执行三步在";
  },
  "us-h-seeker-approve-outreach.acc-h-outreach-2": () => {
    const g = skill("boss-greet-outreach");
    if (!/dry-run/.test(g)) fail("greet 未声明 dry-run 默认");
    return "dry-run 默认在";
  },
  "us-h-seeker-narrate-experience.acc-h-resume-1": () => {
    const r = skill("resume-writer");
    if (!/追问|具体/.test(r)) fail("resume 未声明追问");
    if (!/未提供|留空/.test(r)) fail("resume 未声明留空纪律");
    return "追问 + 留空纪律在";
  },
  "us-h-seeker-narrate-experience.acc-h-resume-2": () => {
    const r = skill("resume-writer");
    if (!/出处|素材|原话/.test(r)) fail("resume 未声明溯源");
    return "段落溯源在";
  },
  "us-h-seeker-decide-offer.acc-h-offer-1": () => {
    const o = skill("offer-check");
    if (!/劳动争议|仲裁/.test(o)) fail("offer-check 未声明劳动争议核验");
    if (!/分位|薪资/.test(o)) fail("offer-check 未声明薪资分位");
    return "核验卡三要素在";
  },
  "us-h-seeker-decide-offer.acc-h-offer-2": () => {
    const o = skill("offer-check");
    // 实测措辞是「不做法律判断，建议冲突时提醒用户咨询专业人士」——同一纪律
    // 的具体表述；按语义判而非按我预期的词。
    if (!/不做法律判断|咨询.*专业|不代答|不催促/.test(o)) fail("offer-check 未声明不代答/不越界纪律");
    return "不越界纪律在（不做法律判断 + 提醒咨询专业意见）";
  },
  "us-a-seeker-search.acc-a-search-1": () => {
    const j = skill("boss-job-search");
    if (!/JSON|json/.test(j)) fail("job-search 未声明 JSON 输出");
    return "结构化输出在";
  },
  "us-a-seeker-search.acc-a-search-2": () => {
    const j = skill("boss-job-search");
    if (!/错误|error|不静默/.test(j)) fail("job-search 未声明错误面");
    return "错误面在";
  },
  "us-a-seeker-outreach-execute.acc-a-outreach-1": () => {
    const g = skill("boss-greet-outreach");
    if (!/回执|成功|限流/.test(g)) fail("greet 未声明结构化回执");
    return "结构化回执在";
  },
  "us-a-seeker-outreach-execute.acc-a-outreach-2": () => {
    const g = skill("boss-greet-outreach");
    if (!/没经用户确认|一条都不发|拒绝/.test(g)) fail("greet 未声明未确认不执行");
    return "未确认拒绝执行（MISSING_APPROVAL）在";
  },
  "us-a-seeker-followup-digest.acc-a-followup-1": () => {
    const f = skill("boss-chat-followup");
    if (!/跟进|未回|时间/.test(f)) fail("followup 未声明跟进面");
    return "跟进面在";
  },
  "us-a-seeker-followup-digest.acc-a-followup-2": () => {
    const f = skill("boss-chat-followup");
    if (!/实时|缓存|AUTH|登录/.test(f)) fail("followup 未声明真实态/登录");
    return "真实态/登录语义在";
  },
  // ── us-h-recruiter-choose-path：招聘方按资源选择招聘方式（真实命令输出锚） ──
  "us-h-recruiter-choose-path.acc-h-rpath-1": () => {
    const r = runRecruiterGuide([
      "--intent",
      "collect-resumes",
      "--what",
      "平台工程师",
      "--habit",
      "传统平台发 JD 收简历",
    ]);
    if (r.recommended !== "traditional") fail(`只想发 JD 收简历应给传统路径，实际 ${r.recommended}`);
    const steps = (r.primaryPath?.steps ?? []).map((s) => s.label);
    if (steps.join("→") !== "发 JD→筛人→约面") {
      fail(`传统路径步骤应为 发 JD→筛人→约面，实际 ${steps.join("→")}`);
    }
    const boundary = r.primaryPath?.boundary ?? {};
    if (boundary.isAts !== false || !/不做 ATS/.test(boundary.statement ?? "")) {
      fail(`未说明本产品不做 ATS：${JSON.stringify(boundary)}`);
    }
    for (const item of ["岗位列表轰炸", "简历自动筛人", "面试流程管理"]) {
      if (!(boundary.statement ?? "").includes(item)) fail(`ATS 边界未点名「${item}」`);
    }
    const upgrade = r.upgradeOption ?? {};
    if (upgrade.pathId !== "commitment" || !/若想按判据裁决录用，可立承诺/.test(upgrade.title ?? "")) {
      fail(`缺「若想按判据裁决录用，可立承诺」升级选项：${JSON.stringify(upgrade)}`);
    }
    if (r.context?.whatToHire !== "平台工程师" || !/传统平台/.test(r.context?.habit ?? "")) {
      fail(`未回显招什么/习惯方式：${JSON.stringify(r.context)}`);
    }
    return "传统路径 发 JD→筛人→约面；明示本产品不做 ATS；顺带给出可立承诺升级选项";
  },
  "us-h-recruiter-choose-path.acc-h-rpath-2": () => {
    const r = runRecruiterGuide(["--intent", "verifiable-hiring", "--what", "后端工程师"]);
    if (r.recommended !== "commitment") fail(`要求可核录用依据应走承诺路径，实际 ${r.recommended}`);
    const costs = r.costs ?? [];
    const costText = costs.map((c) => `${c.label} ${c.detail}`).join("\n");
    for (const [what, pattern] of [
      ["判据", /判据/],
      ["counterCase", /counterCase/],
      ["期限", /期限/],
      ["在险额", /在险额/],
      ["第三方可复跑", /第三方[^\n]*复跑|复跑[^\n]*第三方/],
    ]) {
      if (!pattern.test(costText)) fail(`承诺路径代价未明示「${what}」：${costText}`);
    }
    if (costs.length < 3 || costs.some((c) => c.required !== true)) {
      fail(`承诺路径代价应逐条必填（≥3 条）：${JSON.stringify(costs)}`);
    }
    if (r.guarantees?.thirdPartyRerun !== true) fail("未声明录用结论可被第三方复跑");
    return "承诺路径明示代价：判据与 counterCase、期限与在险额、录用结论可被第三方复跑";
  },
  // ── us-a-board-refresh：两通道合并单文件看板（真实命令输出锚） ──
  "us-a-board-refresh.acc-a-board-1": () => {
    const dir = mkdtempSync(path.join(tmpdir(), "career-board-probe-"));
    try {
      const dataDir = path.join(dir, "data");
      mkdirSync(dataDir, { recursive: true });
      writeFileSync(
        path.join(dataDir, "search.json"),
        JSON.stringify({
          fetched_at: "2026-12-20T08:00:00.000Z",
          jobs: [
            { jobName: "平台工程师", brandName: "甲公司", jobSalary: "20-30K", cityName: "深圳" },
            { jobName: "后端工程师", brandName: "乙公司", jobSalary: "未标", cityName: "深圳" },
          ],
        }),
      );
      writeFileSync(
        path.join(dataDir, "chats.json"),
        JSON.stringify([
          { name: "招聘者A", company: "甲公司", job: "平台工程师", lastFrom: "them", lastAt: "2026-12-21T09:00:00.000Z" },
          { name: "招聘者B", company: "乙公司", job: "后端工程师", lastFrom: "me", lastAt: "2026-12-18T09:00:00.000Z" },
        ]),
      );
      writeFileSync(
        path.join(dataDir, "applied.json"),
        JSON.stringify({ applied: [{ company: "甲公司", job: "平台工程师", status: "已投", date: "2026-12-19" }] }),
      );
      writeFileSync(
        path.join(dataDir, "commitments.json"),
        JSON.stringify({
          commitments: [
            { id: "cm-1", deliver: "交付A", verdict: "pass", state: "active", deadline: "2026-12-31" },
            { id: "cm-2", deliver: "交付B", verdict: "fail", state: "active", deadline: "2026-12-31" },
            { id: "cm-3", deliver: "交付C", verdict: "undecided", stale: true, deadline: "2026-12-31" },
            { id: "cm-4", deliver: "交付D", state: "active", deadline: "2026-12-31" },
          ],
        }),
      );
      const out = path.join(dir, "board.html");
      const now = "2026-12-27T12:00:00.000Z";
      const report = runBoardRefresh(dataDir, out, now);
      if (!report.ok || report.empty !== false) fail("刷新结果应为有数据（ok 且 empty=false）");
      const t = report.channels?.traditional?.counts ?? {};
      const c = report.channels?.commitment?.counts ?? {};
      if (t.search !== 2 || t.chats !== 2 || t.applied !== 1) fail(`传统通道计数与输入不符：${JSON.stringify(t)}`);
      if (c.commitments !== 4 || c.pass !== 1 || c.fail !== 1 || c.undecided !== 1 || c.pending !== 1 || c.stale !== 1) {
        fail(`承诺通道计数与输入不符：${JSON.stringify(c)}`);
      }
      if (report.totals?.all !== 9) fail(`合计计数应为 9：${JSON.stringify(report.totals)}`);
      if (!existsSync(out)) fail("未生成单文件 HTML");
      const html = readFileSync(out, "utf8");
      if (!/^<!doctype html>/i.test(html) || !/<style>/.test(html)) fail("HTML 非自包含单文件（缺 doctype/style）");
      if (/<(?:link|script|img)[^>]+(?:src|href)\s*=\s*["']https?:/i.test(html) || /https?:\/\//.test(html)) {
        fail("HTML 引用了外部资源，不是单文件看板");
      }
      // 数字与命令 JSON 输出逐项一致
      const kpis = boardKpis(html);
      const expected = {
        "traditional.search": t.search,
        "traditional.chats": t.chats,
        "traditional.applied": t.applied,
        "commitment.commitments": c.commitments,
        "commitment.pass": c.pass,
        "commitment.fail": c.fail,
        "commitment.undecided": c.undecided,
        "commitment.pending": c.pending,
        "commitment.stale": c.stale,
        "total.all": report.totals.all,
      };
      for (const [k, v] of Object.entries(expected)) {
        if (kpis[k] !== String(v)) fail(`KPI ${k} 页面上是 ${kpis[k] ?? "(缺失)"}，JSON 输出是 ${v}`);
      }
      // 两通道分开区块并各自标注来源，记录不跨通道
      const trad = boardSection(html, "traditional");
      const comm = boardSection(html, "commitment");
      for (const src of ["boss search --json", "boss chat --json", "boss applied --json"]) {
        if (!trad.includes(src)) fail(`传统通道区块未标注来源 ${src}`);
      }
      if (!comm.includes("承诺登记账") || !comm.includes("commitments.json")) fail("承诺通道区块未标注承诺来源");
      if (trad.includes("交付A") || comm.includes("平台工程师")) fail("两通道数据混排，未按通道分开");
      return "单文件 HTML；KPI 与 --json 逐项一致；两通道分区并标来源";
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  "us-a-board-refresh.acc-a-board-2": () => {
    const dir = mkdtempSync(path.join(tmpdir(), "career-board-empty-probe-"));
    try {
      const dataDir = path.join(dir, "empty-data");
      mkdirSync(dataDir, { recursive: true });
      const out = path.join(dir, "empty.html");
      const now = "2026-12-27T12:34:56.000Z";
      const report = runBoardRefresh(dataDir, out, now);
      if (report.empty !== true) fail("无数据目录刷新应识别为空态");
      if (report.generatedAt !== now) fail(`刷新时间应为 ${now}，实际 ${report.generatedAt}`);
      if (report.dataTime !== now || report.dataTimeSource !== "refresh") fail("空态必须以刷新时间注明数据时间");
      const allCounts = [
        ...Object.values(report.channels?.traditional?.counts ?? {}),
        ...Object.values(report.channels?.commitment?.counts ?? {}),
        report.totals?.all,
      ];
      if (!allCounts.length || allCounts.some((n) => n !== 0)) fail(`空态计数必须全为 0：${JSON.stringify(allCounts)}`);
      const html = readFileSync(out, "utf8");
      if (!html.includes('data-empty-state="true"')) fail("空态页面缺少空态标记");
      if (!/暂无本地数据/.test(html)) fail("空态页面缺少空态说明");
      if (!html.includes(now)) fail("空态页面未注明数据时间");
      const kpis = boardKpis(html);
      if (!Object.keys(kpis).length || Object.values(kpis).some((v) => v !== "0")) fail("空态页面 KPI 出现非 0 数字（造数）");
      return "空态看板全 0 不造数，标注数据时间（刷新时间）";
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  // ── us-a-commitment-ledger：承诺/判据/裁决登记账（幂等 + 陈旧扫描，真实命令输出锚） ──
  "us-a-commitment-ledger.acc-a-ledger-1": () => {
    const dir = mkdtempSync(path.join(tmpdir(), "commitment-ledger-probe-"));
    try {
      const ledger = path.join(dir, "ledger.json");
      const commitmentInput = {
        deliver: ["一份周报草稿"],
        refuse: ["不写生产", "不对外发布"],
        criteria: [{ criterion: "weekly-report", version: 1, kind: "report-landed" }],
        deadline: "2027-06-30T00:00:00Z",
        atRisk: 50,
        executorKind: "human-with-agents",
      };
      const first = runLedger([
        "register-commitment",
        "--ledger",
        ledger,
        "--data",
        JSON.stringify(commitmentInput),
        "--json",
      ]);
      if (!/^cm-[0-9a-f]{12}$/.test(first.id ?? "")) fail(`承诺登记未返回合法记录 id：${first.id}`);
      if (first.added !== true) fail("首次登记承诺应 added=true");
      const before = readFileSync(ledger, "utf8");
      const again = runLedger([
        "register-commitment",
        "--ledger",
        ledger,
        "--data",
        JSON.stringify(commitmentInput),
        "--json",
      ]);
      if (again.id !== first.id) fail(`同内容重复登记应返回原记录 id：${first.id} → ${again.id}`);
      if (again.added !== false || again.duplicate !== true) fail("同内容重复登记应 added=false/duplicate=true");
      if (JSON.stringify(again.record) !== JSON.stringify(first.record)) {
        fail("重复登记返回的记录应与原记录逐字段一致（不改写既有结论）");
      }
      if (readFileSync(ledger, "utf8") !== before) fail("重复登记不应重写账本文件");

      const verdictInput = {
        commitmentId: first.id,
        state: "pass",
        verdictBy: "judge-alice",
        evidence: [{ rerun: "node scripts/commitment-ledger.mjs read" }],
        decidedAt: "2026-12-27T00:00:00.000Z",
      };
      const v1 = runLedger([
        "register-verdict",
        "--ledger",
        ledger,
        "--data",
        JSON.stringify(verdictInput),
        "--json",
      ]);
      if (!/^v-[0-9a-f]{12}$/.test(v1.id ?? "")) fail(`裁决登记未返回合法记录 id：${v1.id}`);
      if (v1.added !== true || v1.record?.state !== "pass") fail("首次登记裁决应写入 pass 结论");
      const vAgain = runLedger([
        "register-verdict",
        "--ledger",
        ledger,
        "--data",
        JSON.stringify(verdictInput),
        "--json",
      ]);
      if (vAgain.id !== v1.id || vAgain.added !== false) fail("同内容重复登记裁决应返回原记录");
      if (vAgain.record?.state !== "pass" || vAgain.record?.decidedAt !== "2026-12-27T00:00:00.000Z") {
        fail("重复登记不得改写既有裁决结论与时间");
      }
      // 同 id 不同内容必须拒绝覆盖（exit 1）
      const conflict = spawnSync(
        process.execPath,
        [
          LEDGER_CLI,
          "register-verdict",
          "--ledger",
          ledger,
          "--data",
          JSON.stringify({ ...verdictInput, id: v1.id, state: "fail" }),
          "--json",
        ],
        { cwd: ROOT, encoding: "utf8", timeout: 30_000 },
      );
      if (conflict.status !== 1) fail(`同 id 不同内容应以 exit 1 拒绝，实际 ${conflict.status}`);
      const afterConflict = runLedger(["read", "--ledger", ledger, "--json"]);
      const kept = afterConflict.verdicts?.find((v) => v.id === v1.id);
      if (kept?.state !== "pass") fail("冲突登记不得改写既有结论");
      return "承诺/裁决登记返回内容寻址 id；同内容重复登记 added=false 返回原记录且文件不变；冲突拒绝覆盖";
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  "us-a-commitment-ledger.acc-a-ledger-2": () => {
    const dir = mkdtempSync(path.join(tmpdir(), "commitment-ledger-stale-probe-"));
    try {
      const ledger = path.join(dir, "ledger.json");
      const cm = runLedger([
        "register-commitment",
        "--ledger",
        ledger,
        "--data",
        JSON.stringify({
          deliver: ["一份周报草稿"],
          refuse: ["不写生产"],
          criteria: [{ criterion: "weekly-report", version: 1, kind: "report-landed" }],
          deadline: "2027-06-30T00:00:00Z",
          atRisk: 50,
        }),
        "--json",
      ]);
      const cm2 = runLedger([
        "register-commitment",
        "--ledger",
        ledger,
        "--data",
        JSON.stringify({
          deliver: ["另一份交付"],
          refuse: ["不发布"],
          criteria: [{ criterion: "other-criteria", version: 1, kind: "check" }],
          deadline: "2027-06-30T00:00:00Z",
          atRisk: 10,
        }),
        "--json",
      ]);
      const baseVerdict = {
        commitmentId: cm.id,
        state: "pass",
        verdictBy: "judge-bob",
        evidence: [{ rerun: "node scripts/commitment-ledger.mjs read" }],
        decidedAt: "2026-12-27T00:00:00.000Z",
        expiresAt: "2027-06-30T00:00:00Z",
      };
      const vOld = runLedger([
        "register-verdict",
        "--ledger",
        ledger,
        "--data",
        JSON.stringify(baseVerdict),
        "--json",
      ]);
      // 到期时间不同的裁决独立入账（承载「裁决到期」触发）
      const vEarly = runLedger([
        "register-verdict",
        "--ledger",
        ledger,
        "--data",
        JSON.stringify({ ...baseVerdict, expiresAt: "2027-01-01T00:00:00Z" }),
        "--json",
      ]);
      if (vEarly.id === vOld.id || vEarly.record?.expiresAt !== "2027-01-01T00:00:00.000Z") {
        fail("到期时间不同的裁决应独立入账");
      }
      // 判据升版：weekly-report 升到 v2（旧 v1 保留）
      const bumped = runLedger([
        "register-criterion",
        "--ledger",
        ledger,
        "--data",
        JSON.stringify({ commitmentId: cm.id, criterion: "weekly-report", version: 2, kind: "report-landed" }),
        "--json",
      ]);
      if (bumped.added !== true || bumped.record?.version !== 2) fail("判据升版应登记新版本（v2）");
      // 另一份承诺的裁决不受影响，保持 current
      const vCurrent = runLedger([
        "register-verdict",
        "--ledger",
        ledger,
        "--data",
        JSON.stringify({ ...baseVerdict, commitmentId: cm2.id }),
        "--json",
      ]);

      const scan1 = runLedger([
        "stale-scan",
        "--ledger",
        ledger,
        "--now",
        "2027-02-01T00:00:00.000Z",
        "--json",
      ]);
      if (scan1.changed !== 2) fail(`陈旧扫描应标记 2 条受影响裁决（升版 1 + 到期 1）：changed=${scan1.changed}`);
      const after1 = readFileSync(ledger, "utf8");

      const read = runLedger(["read", "--ledger", ledger, "--json"]);
      const byId = Object.fromEntries((read.verdicts ?? []).map((v) => [v.id, v]));
      const expectations = [
        [vOld.id, "criterion_bumped(weekly-report:1->2)"],
        [vEarly.id, "expired(2027-01-01T00:00:00.000Z)"],
      ];
      for (const [id, reasonPart] of expectations) {
        const v = byId[id];
        if (!v || v.stale !== true || v.standing !== "stale") {
          fail(`受影响裁决 ${id} 应标 stale 且读面 standing=stale：${JSON.stringify(v)}`);
        }
        if (!(v.staleReasons ?? []).some((r) => r.includes(reasonPart))) {
          fail(`裁决 ${id} 缺陈旧原因 ${reasonPart}：${JSON.stringify(v.staleReasons)}`);
        }
      }
      if (byId[vCurrent.id]?.stale !== false || byId[vCurrent.id]?.standing !== "current") {
        fail(`未受影响的裁决应保持 current：${JSON.stringify(byId[vCurrent.id])}`);
      }
      if (read.counts?.staleVerdicts !== 2 || read.counts?.currentVerdicts !== 1) {
        fail(`读面计数应区分 stale/current：${JSON.stringify(read.counts)}`);
      }
      const scan2 = runLedger([
        "stale-scan",
        "--ledger",
        ledger,
        "--now",
        "2027-02-01T00:00:00.000Z",
        "--json",
      ]);
      if (scan2.changed !== 0 || scan2.newlyStale.length !== 0) {
        fail(`重复陈旧扫描应幂等：changed=${scan2.changed} newlyStale=${JSON.stringify(scan2.newlyStale)}`);
      }
      if (readFileSync(ledger, "utf8") !== after1) fail("幂等扫描不应改写账本文件");
      const text = execFileSync(process.execPath, [LEDGER_CLI, "read", "--ledger", ledger], {
        cwd: ROOT,
        encoding: "utf8",
        timeout: 30_000,
      });
      if (!text.includes("[stale]") || !text.includes("[current]")) {
        fail("人读读面未区分 stale 与 current");
      }
      return "升版/到期裁决标 stale 并带 staleReasons，读面区分 standing；重复扫描 changed=0 且文件不变";
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  // ── us-a-employer-attestation：雇主事实三源核验（真实命令输出锚） ──
  "us-a-employer-attestation.acc-a-attest-1": () => {
    const dir = mkdtempSync(path.join(tmpdir(), "employer-attest-probe-"));
    try {
      const adapters = path.join(dir, "adapters.mjs");
      writeFileSync(
        adapters,
        `export async function business() {
  return { records: [{ name: "深圳市腾讯计算机系统有限公司", creditCode: "91440300708461136T", legalRepresentative: "马化腾", registrationStatus: "存续" }] };
}
export async function judgments() {
  return { count: 3, items: [
    { caseNo: "（2025）粤0305民初1号", title: "劳动争议", cause: "劳动争议", year: 2025, court: "深圳市南山区人民法院" },
    { caseNo: "（2025）粤0305民初2号", title: "劳动争议", cause: "劳动争议", year: 2025, court: "深圳市南山区人民法院" },
    { caseNo: "（2024）粤0305民初3号", title: "劳动合同纠纷", cause: "劳动合同纠纷", year: 2024, court: "深圳市南山区人民法院" }
  ] };
}
export async function wages() {
  return { province: "北京市", year: 2024, urban_unit: 224608, urban_on_post: null };
}
`,
      );
      const now = "2026-12-27T12:00:00.000Z";
      const report = JSON.parse(
        execFileSync(
          process.execPath,
          [ATTEST_CLI, "attest", "--subject", "91440300708461136T", "--province", "北京市", "--year", "2024", "--adapters", adapters, "--now", now, "--json"],
          { cwd: ROOT, encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "pipe"] },
        ),
      );
      if (report.ok !== true || report.degraded !== false) fail("合法主体标识核验应产出 ok 且未降级报告");
      const limitations = Array.isArray(report.limitations) ? report.limitations : [];
      for (const must of ["标题匹配", "存量快照", "隐名"]) {
        if (!limitations.some((item) => typeof item === "string" && item.includes(must))) {
          fail(`报告 limitations 缺少检索局限说明「${must}」：${JSON.stringify(limitations)}`);
        }
      }
      if (typeof report.zeroHitDiscipline !== "string" || !report.zeroHitDiscipline.includes("零命中")) {
        fail(`报告缺 zeroHitDiscipline 零命中纪律说明：${JSON.stringify(report.zeroHitDiscipline)}`);
      }
      for (const key of ["business", "judgments", "wages"]) {
        const s = report.sources?.[key];
        if (!s || s.status !== "ok") fail(`源 ${key} 应返回 ok：${JSON.stringify(s)}`);
        if (!s.source || s.queriedAt !== now) fail(`源 ${key} 缺来源或查询时间：${JSON.stringify(s)}`);
      }
      if (report.sources.business.records?.[0]?.name !== "深圳市腾讯计算机系统有限公司") fail("工商结果未返回主体名称");
      const groups = report.sources.judgments.laborDisputes ?? [];
      const grouped = groups.map((g) => [g.cause, g.year, g.count].join("|")).join(",");
      if (grouped !== "劳动争议|2025|2,劳动合同纠纷|2024|1") fail(`劳动争议未按案由+年份列出：${grouped}`);
      const w = report.sources.wages.calibers ?? {};
      if (w.urban_unit?.value !== 224608 || w.urban_unit?.status !== "ok") fail(`urban_unit 口径缺失：${JSON.stringify(w.urban_unit)}`);
      if (w.urban_on_post?.value !== null || w.urban_on_post?.status !== "not_found") fail(`urban_on_post 应以 null/not_found 标注未查到：${JSON.stringify(w.urban_on_post)}`);
      for (const merged of ["value", "average", "salary"]) {
        if (Object.hasOwn(report.sources.wages, merged)) fail(`薪资两口径被合并出 ${merged} 字段`);
      }

      // 零命中：明确「未查到」/「检索成功、无命中」，不写「无争议」、不估算
      const emptyAdapters = path.join(dir, "empty-adapters.mjs");
      writeFileSync(
        emptyAdapters,
        `export async function business() { return []; }
export async function judgments() { return { count: 0, items: [] }; }
export async function wages() { return { province: "北京市", year: 2024, urban_unit: null, urban_on_post: null }; }
`,
      );
      const empty = JSON.parse(
        execFileSync(
          process.execPath,
          [ATTEST_CLI, "attest", "--subject", "91440300708461136T", "--province", "北京市", "--year", "2024", "--adapters", emptyAdapters, "--now", now, "--json"],
          { cwd: ROOT, encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "pipe"] },
        ),
      );
      for (const key of ["business", "judgments", "wages"]) {
        const s = empty.sources[key];
        if (!s?.source || s.queriedAt !== now) fail(`零命中源 ${key} 缺来源或查询时间：${JSON.stringify(s)}`);
      }
      if (empty.sources.business.status !== "empty" || empty.sources.business.label !== "未查到") fail("工商零命中应标 未查到");
      if (empty.sources.wages.status !== "empty" || empty.sources.wages.label !== "未查到") {
        fail(`工资零命中应标 未查到：${JSON.stringify(empty.sources.wages)}`);
      }
      if (empty.sources.judgments.label !== "检索成功、无命中" || empty.sources.judgments.zeroHit !== true) {
        fail(`裁判文书零命中应写「检索成功、无命中」：${JSON.stringify(empty.sources.judgments)}`);
      }
      if (JSON.stringify(empty).includes("无争议")) fail("零命中输出不得写「无争议」");
      for (const key of ["urban_unit", "urban_on_post"]) {
        if (empty.sources.wages.calibers[key].value !== null) fail(`零命中薪资口径 ${key} 必须以 null 标注未查到`);
        if (empty.sources.wages.calibers[key].status !== "not_found") fail(`零命中薪资口径 ${key} 应标 not_found`);
      }

      // 主体锚：品牌名拒绝（只接受统一社会信用代码或企业法律全称）
      const brandRejected = spawnSync(
        process.execPath,
        [ATTEST_CLI, "attest", "--subject", "腾讯", "--province", "北京市", "--json"],
        { cwd: ROOT, encoding: "utf8", timeout: 30_000 },
      );
      if (brandRejected.status !== 2 || !/ANCHOR_BRAND_REJECTED/.test(brandRejected.stderr ?? "")) {
        fail(`品牌名主体锚应被拒绝并提示改用信用代码或法律全称：status=${brandRejected.status} stderr=${brandRejected.stderr}`);
      }
      return "三源各自返回且带来源+查询时间；劳动争议按案由+年份；薪资两口径分列；零命中明确标注不估算";
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  "us-a-employer-attestation.acc-a-attest-2": () => {
    const dir = mkdtempSync(path.join(tmpdir(), "employer-attest-unavailable-probe-"));
    try {
      const now = "2026-12-27T12:00:00.000Z";
      const adapters = path.join(dir, "unavailable-adapters.mjs");
      writeFileSync(
        adapters,
        `export async function business() {
  return { records: [{ name: "深圳市腾讯计算机系统有限公司", creditCode: "91440300708461136T", registrationStatus: "存续" }] };
}
export async function judgments() {
  throw new Error("wenshu gateway timeout");
}
export async function wages() {
  return { unavailable: true, reason: "gateway_502" };
}
`,
      );
      const report = JSON.parse(
        execFileSync(
          process.execPath,
          [ATTEST_CLI, "attest", "--subject", "91440300708461136T", "--province", "北京市", "--year", "2024", "--adapters", adapters, "--now", now, "--json"],
          { cwd: ROOT, encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "pipe"] },
        ),
      );
      if (report.degraded !== true) fail("有源不可用时报告应标 degraded=true");
      const j = report.sources.judgments;
      if (j.status !== "unavailable" || !/timeout/.test(j.reason ?? "")) fail(`裁判文书源应标 unavailable 且带原因：${JSON.stringify(j)}`);
      if (!Array.isArray(j.fallback) || j.fallback.length === 0) fail("裁判文书源不可用缺降级路径 fallback");
      const w = report.sources.wages;
      if (w.status !== "unavailable" || w.reason !== "gateway_502") fail(`工资源应标 unavailable：${JSON.stringify(w)}`);
      if (!Array.isArray(w.fallback) || w.fallback.length === 0) fail("工资源不可用缺降级路径 fallback");
      for (const key of ["urban_unit", "urban_on_post"]) {
        if (w.calibers[key].value !== null) fail(`源不可用时薪资口径 ${key} 被估算填充：${JSON.stringify(w.calibers[key])}`);
      }
      if (report.sources.business.status !== "ok") fail("未受影响的工商源应照常返回结果");

      // 无适配器默认：三源 unavailable + 降级路径，不造数
      const bare = JSON.parse(
        execFileSync(
          process.execPath,
          [ATTEST_CLI, "attest", "--subject", "91440300708461136T", "--province", "北京市", "--year", "2024", "--now", now, "--json"],
          { cwd: ROOT, encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "pipe"] },
        ),
      );
      if (bare.degraded !== true || bare.unavailable.length !== 3) fail("未配置适配器时三源应全部标 unavailable");
      for (const key of ["business", "judgments", "wages"]) {
        const s = bare.sources[key];
        if (s.status !== "unavailable" || !Array.isArray(s.fallback) || s.fallback.length === 0) {
          fail(`无适配器源 ${key} 应 unavailable 且带降级路径：${JSON.stringify(s)}`);
        }
      }
      if (bare.sources.wages.calibers.urban_unit.value !== null || bare.sources.wages.calibers.urban_on_post.value !== null) {
        fail("无适配器时薪资口径不得估算填充");
      }

      // 缺 --province：工资源 unavailable/province_missing + 补参降级路径，两口径保持 null
      const noProvince = JSON.parse(
        execFileSync(
          process.execPath,
          [ATTEST_CLI, "attest", "--subject", "91440300708461136T", "--year", "2024", "--adapters", adapters, "--now", now, "--json"],
          { cwd: ROOT, encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "pipe"] },
        ),
      );
      const npw = noProvince.sources.wages;
      if (npw.status !== "unavailable" || npw.reason !== "province_missing") {
        fail(`缺省份时工资源应标 unavailable/province_missing：${JSON.stringify(npw)}`);
      }
      if (!Array.isArray(npw.fallback) || !npw.fallback.some((item) => typeof item === "string" && item.includes("--province"))) {
        fail(`缺省份降级路径应提示补 --province：${JSON.stringify(npw.fallback)}`);
      }
      if (npw.calibers.urban_unit.value !== null || npw.calibers.urban_on_post.value !== null) {
        fail("缺省份时薪资口径不得估算填充");
      }
      return "某源不可用标 unavailable 并给降级路径；未用估算填充；未配置适配器同样降级不造数";
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  // ── us-h-recruiter-decide-bid：招聘方审议价书与试作并结构化拍板（真跑 bid-review CLI） ──
  "us-h-recruiter-decide-bid.acc-h-bid-1": () => {
    const dir = mkdtempSync(path.join(tmpdir(), "career-bid-review-1-"));
    try {
      const ledger = path.join(dir, "ledger.json");
      const cm = runLedger(["register-commitment", "--ledger", ledger, "--data", JSON.stringify(BID_COMMITMENT), "--json"]);
      if (cm.id !== BID_COMMITMENT_ID || cm.record?.atRisk !== 200) {
        fail(`承诺登记未返回预期 id/在险额：${JSON.stringify(cm.record)}`);
      }
      const trial = bidTrial("bid-1");
      const bidFile = path.join(dir, "bid.json");
      writeFileSync(
        bidFile,
        JSON.stringify(
          bidBase({
            trial,
            evidence: [
              { criterion: "tests-pass", command: 'node -e "process.exit(0)"', path: "out/audit.log", exitCode: 0 },
            ],
          }),
        ),
      );

      // 审阅卡：承诺 id + 判据版本 + 可复跑证据 + 在险额与期限 + 三形作答
      const cardFile = path.join(dir, "card.json");
      const cardRun = runBidCli(["card", "--bid", bidFile, "--ledger", ledger, "--now", BID_NOW, "--out", cardFile, "--json"]);
      if (cardRun.status !== 0) fail(`card 应成功：${cardRun.stderr || cardRun.stdout}`);
      const card = cardRun.json;
      if (card?.schema !== "bid-review-card/v1" || !/^brc-[0-9a-f]{12}$/.test(card.id ?? "")) {
        fail(`审阅卡 schema/id 不符：${JSON.stringify(card).slice(0, 200)}`);
      }
      if (card.commitmentId !== BID_COMMITMENT_ID) fail(`卡片缺承诺 id：${card.commitmentId}`);
      if (card.criteriaVersion?.["report-landed"] !== 1 || card.criteriaVersion?.["tests-pass"] !== 1) {
        fail(`卡片缺判据版本：${JSON.stringify(card.criteriaVersion)}`);
      }
      if (!/report-landed@v1/.test(card.criteriaVersionLabel ?? "")) fail(`判据版本展示不符：${card.criteriaVersionLabel}`);
      if (card.atRisk !== 200 || card.deadline !== "2027-01-31T00:00:00.000Z") {
        fail(`卡片缺在险额与期限：${card.atRisk} / ${card.deadline}`);
      }
      if (card.trial?.status !== "delivered" || card.trial?.deliverables?.length !== 2) {
        fail(`卡片未展示试作结果：${JSON.stringify(card.trial)}`);
      }
      const evs = card.evidence ?? [];
      if (evs.length < 3 || card.usableEvidenceCount < 3) fail(`可复跑证据不足：${evs.length} usable=${card.usableEvidenceCount}`);
      if (!evs.every((e) => e.command || e.path)) fail(`证据缺可复跑命令/路径：${JSON.stringify(evs)}`);
      if (!evs.some((e) => e.source === "trial") || !evs.some((e) => e.source === "bid")) {
        fail("卡片证据应同时含竞价证据与试作证据");
      }
      if (JSON.stringify(card.answers) !== JSON.stringify(["accept", "reject", "need_more_info"])) {
        fail(`三形作答集合不符：${JSON.stringify(card.answers)}`);
      }
      if (card.answerLabels?.accept !== "接受" || card.answerLabels?.reject !== "拒绝" || card.answerLabels?.need_more_info !== "需补充") {
        fail(`三形标签不符：${JSON.stringify(card.answerLabels)}`);
      }
      if (card.canAccept !== true || card.blockers?.length !== 0 || card.staleCitations?.length !== 0) {
        fail(`齐备竞价应可接受：${JSON.stringify(card.blockers)}`);
      }
      if (!existsSync(cardFile) || JSON.stringify(JSON.parse(readFileSync(cardFile, "utf8"))) !== JSON.stringify(card)) {
        fail("--out 卡片与 --json 输出不一致");
      }

      // 结构化三形拍板留痕：接受 + 需补充 + 拒绝
      const storeFile = path.join(dir, "decisions.json");
      const acceptRun = runBidCli([
        "decide", "--card", cardFile, "--decision", "accept", "--by", "hr-alice", "--note", "证据齐备，接受",
        "--store", storeFile, "--now", BID_NOW, "--json",
      ]);
      if (acceptRun.status !== 0 || acceptRun.json?.added !== true) {
        fail(`accept 应留痕：${acceptRun.stderr || acceptRun.stdout}`);
      }
      const rec = acceptRun.json.record ?? {};
      if (!/^bd-[0-9a-f]{12}$/.test(rec.id ?? "")) fail(`拍板记录 id 非法：${rec.id}`);
      if (rec.decision !== "accept" || rec.answerLabel !== "接受" || rec.by !== "hr-alice") fail("拍板记录缺三形/决定人");
      if (rec.cardId !== card.id || rec.commitmentId !== BID_COMMITMENT_ID) fail("拍板记录缺卡片/承诺 id");
      if (rec.criteriaVersion?.["report-landed"] !== 1 || rec.atRisk !== 200 || rec.deadline !== "2027-01-31T00:00:00.000Z") {
        fail("拍板记录缺判据版本/在险额/期限");
      }
      if (!Array.isArray(rec.evidence) || rec.evidence.length < 3) fail("拍板记录缺证据快照");
      const storeText = readFileSync(storeFile, "utf8");

      // 同内容重复拍板 → 幂等（added=false，账不变）
      const dupRun = runBidCli([
        "decide", "--card", cardFile, "--decision", "accept", "--by", "hr-alice", "--note", "证据齐备，接受",
        "--store", storeFile, "--now", "2026-12-29T00:00:00.000Z", "--json",
      ]);
      if (dupRun.status !== 0 || dupRun.json?.added !== false || dupRun.json?.id !== rec.id) {
        fail(`重复拍板应幂等：${dupRun.stdout}`);
      }
      if (readFileSync(storeFile, "utf8") !== storeText) fail("重复拍板不应重写留痕账");

      const needRun = runBidCli([
        "decide", "--card", cardFile, "--decision", "need_more_info", "--by", "hr-alice", "--note", "补充第三方复跑记录",
        "--store", storeFile, "--now", BID_NOW, "--json",
      ]);
      if (needRun.status !== 0 || needRun.json?.record?.decision !== "need_more_info") fail("need_more_info 应可作答落账");
      const rejectRun = runBidCli([
        "decide", "--card", cardFile, "--decision", "reject", "--by", "hr-bob", "--note", "竞价超预算",
        "--store", storeFile, "--now", BID_NOW, "--json",
      ]);
      if (rejectRun.status !== 0 || rejectRun.json?.record?.decision !== "reject") fail("reject 应可作答落账");

      // 口头「行吧」不算数：INVALID_DECISION 拒收，留痕账不变
      const oralRun = runBidCli([
        "decide", "--card", cardFile, "--decision", "行吧", "--by", "hr-alice", "--store", storeFile, "--now", BID_NOW, "--json",
      ]);
      if (oralRun.status !== 1 || oralRun.error?.code !== "INVALID_DECISION" || !/三形/.test(oralRun.error?.message ?? "")) {
        fail(`口头拍板应 INVALID_DECISION：${oralRun.status} ${oralRun.stderr}`);
      }
      const readRun = runBidCli(["read", "--store", storeFile, "--commitment", BID_COMMITMENT_ID, "--json"]);
      if (readRun.status !== 0) fail(`read 应成功：${readRun.stderr || readRun.stdout}`);
      const counts = readRun.json?.counts ?? {};
      if (counts.decisions !== 3 || counts.accept !== 1 || counts.reject !== 1 || counts.need_more_info !== 1) {
        fail(`留痕三形计数不符：${JSON.stringify(counts)}`);
      }
      return "审阅卡展示 承诺 id(cm-bid-20261228)+判据版本(report-landed@v1/tests-pass@v1)+可复跑证据(命令/路径)+在险额 200+期限 2027-01-31；三形 accept/reject/need_more_info 作答留痕（幂等），口头「行吧」INVALID_DECISION 拒收";
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  "us-h-recruiter-decide-bid.acc-h-bid-2": () => {
    const dir = mkdtempSync(path.join(tmpdir(), "career-bid-review-2-"));
    try {
      const ledger = path.join(dir, "ledger.json");
      runLedger(["register-commitment", "--ledger", ledger, "--data", JSON.stringify(BID_COMMITMENT), "--json"]);
      // 历史裁决已过期（expiresAt 早于审阅时刻；未手工跑 stale-scan，审阅时必须标陈旧）
      const old = runLedger([
        "register-verdict",
        "--ledger",
        ledger,
        "--data",
        JSON.stringify({
          commitmentId: BID_COMMITMENT_ID,
          state: "pass",
          verdictBy: "arbiter-li",
          criterionVersions: { "report-landed": 1, "tests-pass": 1 },
          evidence: [{ criterion: "tests-pass", ref: "cmd: node --test scripts/audit.test.mjs" }],
          decidedAt: "2026-12-21T00:00:00.000Z",
          expiresAt: "2026-12-25T00:00:00.000Z",
        }),
        "--json",
      ]);
      if (!/^v-[0-9a-f]{12}$/.test(old.id ?? "")) fail(`历史裁决 id 非法：${old.id}`);
      const ledgerBefore = readFileSync(ledger, "utf8");
      const trial = bidTrial("bid-2");
      const bidFile = path.join(dir, "bid.json");
      writeFileSync(
        bidFile,
        JSON.stringify(
          bidBase({
            trial,
            evidence: [
              { criterion: "report-landed", verdictId: old.id },
              { criterion: "tests-pass", command: 'node -e "process.exit(0)"', path: "out/audit.log", exitCode: 0 },
            ],
            history: [{ verdictId: old.id }],
          }),
        ),
      );

      const cardRun = runBidCli(["card", "--bid", bidFile, "--ledger", ledger, "--now", BID_NOW, "--json"]);
      if (cardRun.status !== 0) fail(`card 应成功：${cardRun.stderr || cardRun.stdout}`);
      const card = cardRun.json;
      const h = card.history?.[0] ?? {};
      if (h.id !== old.id || h.kind !== "verdict") fail(`卡片缺历史履约引用：${JSON.stringify(card.history)}`);
      if (h.stale !== true || h.standing !== "stale" || h.usableForAcceptance !== false || h.requiresReevidence !== true) {
        fail(`过期裁决应标陈旧且不可作为接受依据：${JSON.stringify(h)}`);
      }
      if (!(h.staleReasons ?? []).some((r) => r.startsWith("expired("))) {
        fail(`陈旧原因缺 expired(...)：${JSON.stringify(h.staleReasons)}`);
      }
      const staleEv = (card.evidence ?? []).find((e) => e.verdictId === old.id);
      if (!staleEv || staleEv.stale !== true || staleEv.usableForAcceptance !== false || staleEv.requiresReevidence !== true) {
        fail(`引用过期裁决的证据应标陈旧且不计入：${JSON.stringify(staleEv)}`);
      }
      if (!Array.isArray(card.staleCitations) || card.staleCitations.length < 2) {
        fail(`staleCitations 缺陈旧引用清单：${JSON.stringify(card.staleCitations)}`);
      }
      if (card.canAccept !== false) fail("存在陈旧引用时 canAccept 应为 false");
      const codes = (card.blockers ?? []).map((b) => b.code);
      if (!codes.includes("STALE_HISTORY_CITED") || !codes.includes("STALE_EVIDENCE_CITED")) {
        fail(`阻断项缺陈旧引用原因：${JSON.stringify(codes)}`);
      }
      // 审阅只读账本（不写回 stale 扫描）
      if (readFileSync(ledger, "utf8") !== ledgerBefore) fail("审阅卡的陈旧扫描不应改写原登记账");

      // 接受被拒：STALE_ACCEPTANCE_BLOCKED，且不落拍板账
      const storeFile = path.join(dir, "decisions.json");
      const blockedRun = runBidCli([
        "decide", "--bid", bidFile, "--ledger", ledger, "--decision", "accept", "--by", "hr-alice",
        "--store", storeFile, "--now", BID_NOW, "--json",
      ]);
      if (blockedRun.status !== 1 || blockedRun.error?.code !== "STALE_ACCEPTANCE_BLOCKED") {
        fail(`过期裁决引用下 accept 应 STALE_ACCEPTANCE_BLOCKED：${blockedRun.status} ${blockedRun.stderr}`);
      }
      if (!(blockedRun.error?.staleCitations ?? []).length) fail("接受被拒错误缺 staleCitations");
      if (existsSync(storeFile)) fail("接受被拒不得写拍板留痕账");

      // 需补充可作答并留痕（陈旧引用随记录保留）
      const needRun = runBidCli([
        "decide", "--bid", bidFile, "--ledger", ledger, "--decision", "need_more_info", "--by", "hr-alice",
        "--note", "请重新举证", "--store", storeFile, "--now", BID_NOW, "--json",
      ]);
      if (needRun.status !== 0 || needRun.json?.record?.decision !== "need_more_info") {
        fail(`需补充应可落账：${needRun.stderr || needRun.stdout}`);
      }
      if (!Array.isArray(needRun.json.record.staleCitations) || needRun.json.record.staleCitations.length < 2) {
        fail("拍板记录未保留陈旧引用清单");
      }
      return "过期历史裁决在审阅卡标 stale（staleReasons=expired(...)、requiresReevidence、usableForAcceptance=false），证据条目不计入可复跑证据；accept 被拒 STALE_ACCEPTANCE_BLOCKED 且不落账；need_more_info 可作答并保留陈旧引用";
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  // ── us-a-import-jobposting：导入岗位即归一化并挂主体锚（真跑兄弟仓 fd-recruitment-mcp） ──
  "us-a-import-jobposting.acc-a-import-1": () => {
    const run = runRecruitmentScenario("acc-a-import-1");
    const receipt = loadRecruitmentReceipt();
    assertImportReceipt(receipt);
    return `pytest ${run.testLine}；${run.probeLine}；回执 ${RECRUITMENT_RECEIPT}（${receipt.date}，fd-recruitment-mcp@${receipt.subject.commit.slice(0, 7)}）`;
  },
  "us-a-import-jobposting.acc-a-import-2": () => {
    const run = runRecruitmentScenario("acc-a-import-2");
    const receipt = loadRecruitmentReceipt();
    assertErrorReceipt(receipt);
    return `pytest ${run.testLine}；${run.probeLine}；回执错误码与 0 岗位一致`;
  },
  // ── us-a-trial-produce：agent 代候选方完成试作交付并留证（真跑 trial-produce CLI） ──
  "us-a-trial-produce.acc-a-trial-1": () => {
    const dir = mkdtempSync(path.join(tmpdir(), "career-trial-produce-1-"));
    try {
      // 三件套齐备 → 确认通过（边界内容寻址 id）
      const boundaryFile = path.join(dir, "boundary.json");
      writeFileSync(boundaryFile, JSON.stringify(TRIAL_BOUNDARY));
      const confirmed = runTrialCli(["confirm", "--input", boundaryFile, "--now", TRIAL_NOW, "--json"]);
      if (confirmed.status !== 0 || confirmed.json?.confirmed !== true) {
        fail(`三件套齐备应确认通过：${confirmed.stderr || confirmed.stdout}`);
      }
      if (!/^tb-[0-9a-f]{12}$/.test(confirmed.json.boundary?.id ?? "")) {
        fail(`边界缺内容寻址 id：${confirmed.json.boundary?.id}`);
      }

      // 在确认边界内执行试作：交付物/停止点严格按边界 + 可复跑证据（路径+sha256+命令/exitCode 实跑）
      const produced = trialProduce(dir, { tag: "in-bound" });
      if (produced.status !== 0 || produced.json?.status !== "delivered") {
        fail(`边界内试作应交付：${produced.stderr || produced.stdout}`);
      }
      const outcome = produced.json;
      if (outcome.boundaryId !== confirmed.json.boundary.id) fail("试作结果未钉住确认边界 id");
      if (outcome.stopPoint !== TRIAL_BOUNDARY.stopPoint || outcome.stoppedAt !== TRIAL_BOUNDARY.stopPoint) {
        fail(`停止点未按确认边界：${outcome.stopPoint}`);
      }
      const ids = (outcome.deliverables ?? []).map((d) => d.id);
      if (JSON.stringify(ids) !== JSON.stringify(TRIAL_BOUNDARY.deliverables.map((d) => d.id))) {
        fail(`交付物与确认边界不一致：${JSON.stringify(ids)}`);
      }
      for (const d of outcome.deliverables) {
        const ev = d.evidence?.[0] ?? {};
        if (!ev.path || !ev.command || ev.exitCode !== 0) {
          fail(`交付物 ${d.id} 缺可复跑证据（path/command/exitCode）：${JSON.stringify(ev)}`);
        }
        const abs = path.join(produced.outDir, d.path);
        if (!existsSync(abs)) fail(`交付物未落盘：${abs}`);
        if (trialSha256(readFileSync(abs, "utf8")) !== d.sha256) fail(`交付物 ${d.id} sha256 与证据不一致`);
        if (d.stoppedAt !== TRIAL_BOUNDARY.stopPoint) fail(`交付物 ${d.id} stoppedAt 未按边界`);
      }

      // 越界请求：拒绝并回报，且不落盘
      const rejected = trialProduce(dir, {
        tag: "out-of-bound",
        request: { additions: ["加做生产部署并上线"], continueBeyondStopPoint: true, deliverables: ["d1", "d9"] },
      });
      if (rejected.status !== 1 || rejected.json?.status !== "rejected" || rejected.json?.code !== "OUT_OF_BOUNDARY") {
        fail(`越界请求应 rejected/OUT_OF_BOUNDARY：${rejected.stdout}`);
      }
      const reasons = (rejected.json.outOfBoundary ?? []).map((x) => `${x.item}:${x.reason}`);
      if (
        !reasons.includes("d9:not_in_confirmed_deliverables") ||
        !reasons.includes("加做生产部署并上线:addition_requires_new_boundary") ||
        !reasons.includes("stopPoint:beyond_confirmed_stop_point")
      ) {
        fail(`越界回报缺原因：${JSON.stringify(reasons)}`);
      }
      if ((rejected.json.deliverables ?? []).length !== 0 || rejected.json.executed !== 0) fail("越界请求不得执行任何交付");
      if (existsSync(rejected.outDir)) fail("越界请求不得落盘任何交付物");
      if (!/越界请求已拒绝/.test(rejected.json.report ?? "")) fail("越界回报缺报告文本");

      // 三件套缺项：不开工并回报缺项
      const { paid: _omitPaid, ...noPaid } = TRIAL_BOUNDARY;
      const refused = trialProduce(dir, { tag: "no-paid", boundary: noPaid });
      if (refused.status !== 1 || refused.json?.status !== "refused" || refused.json?.code !== "BOUNDARY_INCOMPLETE") {
        fail(`三件套缺项应 refused/BOUNDARY_INCOMPLETE：${refused.stdout}`);
      }
      if (!(refused.json.missing ?? []).includes("paid")) fail(`缺项回报未点名 paid：${JSON.stringify(refused.json.missing)}`);
      if (existsSync(refused.outDir)) fail("三件套不齐不得开工落盘");

      return "三件套确认→边界内交付 2 件（停止点=确认边界；证据=路径+sha256+command exit 0 实跑）；越界追加/越过停止点/未知交付物拒绝并回报且不落盘；缺 paid 不开工回报缺项";
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  "us-a-trial-produce.acc-a-trial-2": () => {
    const dir = mkdtempSync(path.join(tmpdir(), "career-trial-produce-2-"));
    try {
      const produced = trialProduce(dir, { tag: "submit" });
      if (produced.status !== 0) fail(`准备交付结果失败：${produced.stderr || produced.stdout}`);
      const outcomeFile = path.join(dir, "outcome.json");
      writeFileSync(outcomeFile, JSON.stringify(produced.json));
      const storeFile = path.join(dir, "fulfillment.json");
      const submitted = runTrialCli([
        "submit",
        "--outcome",
        outcomeFile,
        "--store",
        storeFile,
        "--to",
        "招聘方·试作评审",
        "--date",
        "2026-12-28",
        "--now",
        "2026-12-28T09:30:00.000Z",
        "--json",
      ]);
      if (submitted.status !== 0 || submitted.json?.added !== true) {
        fail(`提交对方应写入本地履约记录：${submitted.stderr || submitted.stdout}`);
      }
      const rec = submitted.json.record ?? {};
      if (rec.commitmentId !== TRIAL_BOUNDARY.commitmentId) fail(`履约记录缺承诺 id：${rec.commitmentId}`);
      if (rec.criteriaVersion !== TRIAL_BOUNDARY.criteriaVersion) fail(`履约记录缺判据版本：${rec.criteriaVersion}`);
      if (rec.date !== "2026-12-28") fail(`履约记录缺日期：${rec.date}`);
      if (rec.submittedTo !== "招聘方·试作评审") fail(`履约记录缺提交对象：${rec.submittedTo}`);
      const evs = rec.evidence ?? [];
      if (evs.length < 2 || !evs.every((e) => e.command || e.path)) fail(`履约记录证据不完整：${JSON.stringify(evs)}`);
      if (!rec.id?.startsWith("fr-")) fail(`履约记录缺 id：${rec.id}`);

      const read1 = runTrialCli(["read", "--store", storeFile, "--json"]);
      if (read1.json?.counts?.current !== 1 || read1.json.records?.[0]?.standing !== "current") {
        fail(`新记录应 current：${read1.stdout}`);
      }

      // 判据升版 → 陈旧可追溯（stale + staleReasons），读面区分 standing，重复扫描幂等
      const scan1 = runTrialCli([
        "stale-scan",
        "--store",
        storeFile,
        "--now",
        "2027-01-15T00:00:00.000Z",
        "--criteria",
        `${TRIAL_BOUNDARY.commitmentId}=v2`,
        "--json",
      ]);
      if (scan1.status !== 0 || scan1.json?.changed !== 1) fail(`判据升版应标陈旧 1 条：${scan1.stderr || scan1.stdout}`);
      if (!(scan1.json.newlyStale?.[0]?.reasons ?? []).includes("criterion_bumped(v1->v2)")) {
        fail(`陈旧原因缺 criterion_bumped(v1->v2)：${JSON.stringify(scan1.json.newlyStale)}`);
      }
      const read2 = runTrialCli(["read", "--store", storeFile, "--json"]);
      if (read2.json?.counts?.stale !== 1 || read2.json.records?.[0]?.standing !== "stale") {
        fail(`陈旧记录读面应 standing=stale：${read2.stdout}`);
      }
      const scan2 = runTrialCli([
        "stale-scan",
        "--store",
        storeFile,
        "--now",
        "2027-01-15T00:00:00.000Z",
        "--criteria",
        `${TRIAL_BOUNDARY.commitmentId}=v2`,
        "--json",
      ]);
      if (scan2.json?.changed !== 0) fail(`重复陈旧扫描应幂等（changed=0）：${scan2.stdout}`);

      return "提交对方→本地履约记录含 承诺 id(cm-trial-20261228)+判据版本(v1)+证据(路径/命令)+日期(2026-12-28)；判据升版标 stale 带 staleReasons、读面区分 standing、重复扫描幂等";
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  // ── us-h-seeker-approve-trial：求职者拍板试作边界（真跑 trial-approval CLI） ──
  "us-h-seeker-approve-trial.acc-h-trial-1": () => {
    const dir = mkdtempSync(path.join(tmpdir(), "career-trial-approval-1-"));
    try {
      // 三件套齐备 + 双方确认 + 求职者拍板 → approved/startAllowed
      const proposalFile = path.join(dir, "proposal.json");
      writeFileSync(proposalFile, JSON.stringify(TRIAL_APPROVAL_PROPOSAL));
      const approvedFile = path.join(dir, "approved.json");
      const approved = runTrialApprovalCli([
        "review",
        "--input",
        proposalFile,
        "--now",
        TRIAL_APPROVAL_NOW,
        "--out",
        approvedFile,
        "--json",
      ]);
      if (approved.status !== 0 || approved.json?.status !== "approved" || approved.json?.startAllowed !== true) {
        fail(`三件套齐备应批准开工：${approved.stderr || approved.stdout}`);
      }
      const boundary = approved.json.boundary ?? {};
      if (!/^tb-[0-9a-f]{12}$/.test(boundary.id ?? "")) fail(`批准边界缺内容寻址 id：${boundary.id}`);
      const approval = approved.json.approval ?? {};
      if (!/^ta-[0-9a-f]{12}$/.test(approval.id ?? "")) fail(`拍板记录缺 id：${approval.id}`);
      if (approval.boundaryId !== boundary.id) fail("拍板记录未钉住批准边界 id");
      if (approval.seeker !== TRIAL_APPROVAL_SEEKER || approval.counterparty !== TRIAL_APPROVAL_COUNTERPARTY) {
        fail(`拍板记录缺双方身份：${JSON.stringify(approval)}`);
      }
      if (!approval.checks?.scope || !approval.checks?.paid || !approval.checks?.consent) {
        fail(`拍板记录三件套确认不齐：${JSON.stringify(approval.checks)}`);
      }
      if (boundary.stopPoint !== TRIAL_APPROVAL_PROPOSAL.stopPoint || boundary.paid?.paid !== false) {
        fail("批准边界未按提案写明停止点/付费与否");
      }
      const started = runTrialApprovalCli(["start", "--record", approvedFile, "--json"]);
      if (started.status !== 0 || started.json?.startAllowed !== true) {
        fail(`门禁应允许已拍板边界开工：${started.stderr || started.stdout}`);
      }

      // 缺任一（范围/付费/知情同意/双方确认/求职者拍板）→ 不开工并回报缺项
      const missingCases = [
        ["no-deliverables", (p) => { p.deliverables = []; }, "deliverables"],
        ["no-stop", (p) => { p.stopPoint = " "; }, "stopPoint"],
        ["no-paid", (p) => { delete p.paid; }, "paid"],
        ["no-ownership", (p) => { delete p.consent.ownership; }, "consent.ownership"],
        ["no-usage", (p) => { delete p.consent.usage; }, "consent.usage"],
        ["one-party", (p) => { p.consent.confirmedBy = [TRIAL_APPROVAL_COUNTERPARTY]; }, "consent.confirmedBy"],
        ["no-seeker-approval", (p) => { delete p.seekerApproval; }, "seekerApproval"],
      ];
      let refusedFile = null;
      for (const [tag, mutate, expected] of missingCases) {
        const p = cloneTrialProposal();
        mutate(p);
        const file = path.join(dir, `${tag}.json`);
        writeFileSync(file, JSON.stringify(p));
        const args = ["review", "--input", file, "--now", TRIAL_APPROVAL_NOW, "--json"];
        if (tag === "no-paid") {
          refusedFile = path.join(dir, "no-paid-result.json");
          args.push("--out", refusedFile);
        }
        const res = runTrialApprovalCli(args);
        if (res.status !== 1 || res.json?.status !== "refused" || res.json?.code !== "TRIAL_BOUNDARY_INCOMPLETE") {
          fail(`${tag} 应 refused/TRIAL_BOUNDARY_INCOMPLETE：${res.stderr || res.stdout}`);
        }
        if (res.json.startAllowed !== false || res.json.boundary !== null) fail(`${tag} 不得开工/产出边界`);
        if (!(res.json.missing ?? []).includes(expected)) {
          fail(`${tag} 缺项回报未点名 ${expected}：${JSON.stringify(res.json.missing)}`);
        }
        if (!/不开工/.test(res.json.report ?? "")) fail(`${tag} 回报缺「不开工」报告`);
      }
      const startRefused = runTrialApprovalCli(["start", "--record", refusedFile, "--json"]);
      if (startRefused.status !== 1 || startRefused.json?.startAllowed !== false) {
        fail(`缺项记录门禁不得放行：${startRefused.stdout}`);
      }

      return "三件套齐备+双方确认+求职者拍板→approved/startAllowed（边界 tb-* + 拍板 ta-*）；缺 deliverables/stopPoint/paid/consent.ownership/consent.usage/consent.confirmedBy/seekerApproval 任一→refused 点名缺项、不开工、门禁拒绝";
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  "us-h-seeker-approve-trial.acc-h-trial-2": () => {
    const dir = mkdtempSync(path.join(tmpdir(), "career-trial-approval-2-"));
    try {
      const proposalFile = path.join(dir, "proposal.json");
      writeFileSync(proposalFile, JSON.stringify(TRIAL_APPROVAL_PROPOSAL));
      const approvedFile = path.join(dir, "approved.json");
      const approved = runTrialApprovalCli([
        "review",
        "--input",
        proposalFile,
        "--now",
        TRIAL_APPROVAL_NOW,
        "--out",
        approvedFile,
        "--json",
      ]);
      if (approved.status !== 0) fail(`准备已拍板边界失败：${approved.stderr || approved.stdout}`);
      const oldBoundaryId = approved.json.boundary.id;

      // 追加范围、未重立三件套 → 一律拒绝
      const expandFile = path.join(dir, "expand-reject.json");
      writeFileSync(
        expandFile,
        JSON.stringify({
          additions: ["加做后台管理系统", "顺便把生产部署上线"],
          request: { continueBeyondStopPoint: true, deliverables: ["d1", "d9"] },
        }),
      );
      const rejected = runTrialApprovalCli(["expand", "--boundary", approvedFile, "--input", expandFile, "--json"]);
      if (rejected.status !== 1 || rejected.json?.status !== "rejected" || rejected.json?.code !== "SCOPE_EXPANSION_REQUIRES_NEW_BOUNDARY") {
        fail(`未重立三件套的追加应 rejected/SCOPE_EXPANSION_REQUIRES_NEW_BOUNDARY：${rejected.stderr || rejected.stdout}`);
      }
      if (rejected.json.allowed !== false || rejected.json.continueAllowed !== false || rejected.json.startAllowed !== false) {
        fail(`未确认追加不得继续：${rejected.stdout}`);
      }
      if (rejected.json.boundary !== null || rejected.json.previousBoundaryId !== oldBoundaryId) {
        fail("拒绝追加不得产出新边界或改旧边界 id");
      }
      const reasons = (rejected.json.rejectedAdditions ?? []).map((x) => `${x.item}:${x.reason}`);
      if (
        !reasons.includes("加做后台管理系统:addition_requires_new_boundary") ||
        !reasons.includes("顺便把生产部署上线:addition_requires_new_boundary") ||
        !reasons.includes("stopPoint:beyond_confirmed_stop_point") ||
        !reasons.includes("d9:not_in_confirmed_deliverables")
      ) {
        fail(`拒绝追加回报缺原因：${JSON.stringify(reasons)}`);
      }
      if (!/重立三件套/.test(rejected.json.report ?? "")) fail(`拒绝追加回报未指明先重立三件套：${rejected.json.report}`);

      // 重立的三件套不齐（缺 paid / 无求职者拍板 / 仅对方确认）→ 仍拒绝并点名缺项
      const partial = cloneTrialProposal();
      partial.deliverables = [...partial.deliverables, { id: "d3", title: "后台管理系统" }];
      delete partial.paid;
      delete partial.seekerApproval;
      partial.consent.confirmedBy = [TRIAL_APPROVAL_COUNTERPARTY];
      const partialFile = path.join(dir, "expand-partial.json");
      writeFileSync(partialFile, JSON.stringify({ additions: ["加做后台管理系统"], reestablished: partial }));
      const partialRes = runTrialApprovalCli(["expand", "--boundary", approvedFile, "--input", partialFile, "--json"]);
      if (partialRes.status !== 1 || partialRes.json?.status !== "rejected" || partialRes.json?.continueAllowed !== false) {
        fail(`重立不齐的追加应拒绝：${partialRes.stdout}`);
      }
      for (const field of ["paid", "seekerApproval", "consent.confirmedBy"]) {
        if (!(partialRes.json.missing ?? []).includes(field)) {
          fail(`重立不齐缺项未点名 ${field}：${JSON.stringify(partialRes.json.missing)}`);
        }
      }

      // 重立完整三件套并再次拍板 → 允许继续，新边界取代旧边界
      const next = cloneTrialProposal();
      next.deliverables = [...next.deliverables, { id: "d3", title: "后台管理系统可评审原型" }];
      next.stopPoint = "做到后台管理系统可评审原型与复跑命令为止，不做生产部署";
      next.paid = { paid: true, amount: 800, currency: "CNY", note: "追加范围按有偿试作确认" };
      next.consent = {
        ownership: "试作成果归候选方所有",
        usage: ["仅用于本次招聘评估", "试作验收"],
        confirmedBy: [TRIAL_APPROVAL_SEEKER, TRIAL_APPROVAL_COUNTERPARTY],
        confirmedAt: "2026-12-29T05:20:00.000Z",
      };
      next.seekerApproval = { approved: true, at: "2026-12-29T05:25:00.000Z" };
      const reestablishFile = path.join(dir, "expand-reestablish.json");
      writeFileSync(reestablishFile, JSON.stringify({ additions: ["加做后台管理系统"], reestablished: next }));
      const reapprovedFile = path.join(dir, "reapproved.json");
      const reapproved = runTrialApprovalCli([
        "expand",
        "--boundary",
        approvedFile,
        "--input",
        reestablishFile,
        "--now",
        TRIAL_APPROVAL_NOW,
        "--out",
        reapprovedFile,
        "--json",
      ]);
      if (reapproved.status !== 0 || reapproved.json?.status !== "approved" || reapproved.json?.reapproved !== true) {
        fail(`重立完整三件套并拍板应批准：${reapproved.stderr || reapproved.stdout}`);
      }
      if (reapproved.json.continueAllowed !== true || reapproved.json.startAllowed !== true) {
        fail("重立三件套获批后应允许继续");
      }
      const newBoundary = reapproved.json.boundary ?? {};
      if (newBoundary.id === oldBoundaryId || !/^tb-[0-9a-f]{12}$/.test(newBoundary.id ?? "")) {
        fail(`重立后应是新边界：${newBoundary.id}`);
      }
      if (JSON.stringify(newBoundary.deliverables.map((d) => d.id)) !== JSON.stringify(["d1", "d2", "d3"])) {
        fail(`新边界交付物应为 d1/d2/d3：${JSON.stringify(newBoundary.deliverables)}`);
      }
      if (reapproved.json.previousBoundaryId !== oldBoundaryId || reapproved.json.approval?.supersedes !== oldBoundaryId) {
        fail("新边界/拍板记录未标明取代旧边界");
      }
      if (reapproved.json.approval?.revision !== 2) fail(`重立后拍板修订应为 2：${reapproved.json.approval?.revision}`);
      const startNew = runTrialApprovalCli(["start", "--record", reapprovedFile, "--json"]);
      if (startNew.status !== 0 || startNew.json?.startAllowed !== true || startNew.json?.boundary?.id !== newBoundary.id) {
        fail(`新边界应通过开工门禁：${startNew.stdout}`);
      }

      // 旧边界记录未被悄悄扩大
      const oldRead = JSON.parse(readFileSync(approvedFile, "utf8"));
      if (oldRead.boundary?.id !== oldBoundaryId || oldRead.boundary?.deliverables?.length !== 2) {
        fail("旧边界记录被改写（未经确认的追加不得落入旧边界）");
      }

      return "未重立三件套的追加一律拒绝（点名追加/越停止点/未知交付物原因且不产新边界）；重立不齐点名缺项仍拒；重立完整三件套并拍板→新边界 tb-* 取代旧边界（revision 2、交付物含 d3、可开工），旧边界不变";
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  // ── us-a-resume-draft：agent 按 JD 草拟简历（只用已确认素材，真跑 resume-draft CLI） ──
  "us-a-resume-draft.acc-a-resume-1": () => {
    const dir = mkdtempSync(path.join(tmpdir(), "career-resume-draft-1-"));
    try {
      const jd = {
        title: "高级后端工程师",
        company: "某科技公司",
        text: "负责高并发交易系统，要求熟悉 Node.js、TypeScript、PostgreSQL，有分布式经验。",
        keywords: ["Node.js", "TypeScript", "PostgreSQL", "高并发", "分布式"],
      };
      const run = resumeCliDraft(dir, { tag: "a1", jd, name: "backend" });
      if (run.status !== 0 || run.json?.ok !== true) fail(`draft 应成功：${run.stderr || run.stdout}`);
      if (run.json.version !== 1 || run.json.fileName !== "resume-backend.md") {
        fail(`首个版本应是 resume-backend.md v1：${run.json.fileName} v${run.json.version}`);
      }
      const file1 = run.json.file;
      if (!existsSync(file1)) fail(`简历文件未落盘：${file1}`);
      const md1 = readFileSync(file1, "utf8");
      const digest = createHash("sha256").update(md1, "utf8").digest("hex");
      if (run.json.sha256 !== digest) fail("JSON sha256 与落盘文件不一致");

      // 只用已确认素材：未确认/已删除素材不得写入，只在 excluded 记 id
      for (const forbidden of ["某未确认大厂", "精通 Kubernetes", "已删除公司", "已删除的段落"]) {
        if (md1.includes(forbidden)) fail(`未确认/已删除素材被写入正文：${forbidden}`);
      }
      if (!(run.json.materials?.excluded?.unconfirmed ?? []).includes("mat-unconf-1")) {
        fail(`未确认素材未记入 excluded：${JSON.stringify(run.json.materials?.excluded)}`);
      }
      if (!(run.json.materials?.excluded?.deleted ?? []).includes("mat-deleted-1")) {
        fail(`已删除素材未记入 excluded：${JSON.stringify(run.json.materials?.excluded)}`);
      }
      if ((run.json.pendingSupplement ?? []).length !== 0) {
        fail(`JD 关键词全部被已确认素材覆盖时待补充清单应为空：${JSON.stringify(run.json.pendingSupplement)}`);
      }

      // 每段挂素材 id：待补充清单之前的正文每条列表项/小标题都以 [素材:<id>] 或 [JD] 结尾
      const body = md1.split("## 待补充清单")[0];
      const contentLines = body.split("\n").filter((l) => l.startsWith("- ") || l.startsWith("### "));
      if (contentLines.length < 8) fail(`正文内容段过少：${contentLines.length}`);
      for (const line of contentLines) {
        if (!/\[(素材:mat-[a-z0-9-]+|JD)\]$/.test(line)) fail(`正文段缺素材 id：${line}`);
      }
      for (const id of ["mat-profile-1", "mat-exp-1", "mat-exp-2", "mat-project-1", "mat-skill-1", "mat-edu-1"]) {
        if (!md1.includes(`[素材:${id}]`)) fail(`正文缺素材 id 标注：${id}`);
      }
      if (!md1.includes("## 出处索引") || !md1.includes("`mat-exp-1`：用户原话：我在某支付公司做后端")) {
        fail("出处索引缺素材 id → 原话出处");
      }

      // 按 JD 关键词重排：命中关键词最多的要点排前
      const expLines = md1.split("## 工作经历")[1].split(/\n## /)[0].split("\n").filter((l) => l.startsWith("- "));
      const hi = expLines.findIndex((l) => l.includes("主导交易系统重构"));
      const lo = expLines.findIndex((l) => l.includes("维护订单后台日常需求"));
      if (!(hi >= 0 && lo > hi)) fail(`工作经历要点未按 JD 关键词重排：${JSON.stringify(expLines)}`);
      if (!(md1.indexOf("mat-exp-1") < md1.indexOf("mat-exp-2"))) fail("工作经历条目未按 JD 命中数重排");

      // 再生成：不覆盖旧版——另存 -v2.md，旧文件字节不变
      const again = resumeCliDraft(dir, { tag: "a1", jd, name: "backend" });
      if (again.status !== 0 || again.json?.version !== 2 || again.json?.fileName !== "resume-backend-v2.md") {
        fail(`第二次生成应输出独立文件 resume-backend-v2.md：${again.stdout}`);
      }
      if (again.json.file === file1) fail("第二次生成复用了旧文件路径");
      if (readFileSync(file1, "utf8") !== md1) fail("旧版简历文件被覆盖改写");
      if (!existsSync(path.join(run.outDir, "resume-backend-v2.md"))) fail("v2 文件未落盘");

      return "已确认素材生成独立文件 resume-backend.md（每段 [素材:<id>] 标注+出处索引，未确认/已删除素材未写入）；按 JD 关键词重排（命中要点/条目排前）；再次生成另存 resume-backend-v2.md 且旧版字节不变";
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  "us-a-resume-draft.acc-a-resume-2": () => {
    const dir = mkdtempSync(path.join(tmpdir(), "career-resume-draft-2-"));
    try {
      const jd = {
        title: "高级后端工程师",
        company: "某科技公司",
        text: "要求熟悉 Node.js，了解 Kubernetes、数据治理与 Rust 优先。",
        keywords: ["Node.js", "Kubernetes", "数据治理", "Rust"],
      };
      const run = resumeCliDraft(dir, { tag: "a2", jd, name: "backend-rust" });
      if (run.status !== 0 || run.json?.ok !== true) fail(`draft 应成功：${run.stderr || run.stdout}`);
      const pending = (run.json.pendingSupplement ?? []).map((p) => p.keyword);
      if (JSON.stringify(pending) !== JSON.stringify(["Kubernetes", "数据治理", "Rust"])) {
        fail(`待补充清单应为对不上的 JD 关键词：${JSON.stringify(pending)}`);
      }
      const matched = (run.json.matchedKeywords ?? []).map((m) => m.keyword);
      if (JSON.stringify(matched) !== JSON.stringify(["Node.js"])) fail(`已匹配关键词应只有 Node.js：${JSON.stringify(matched)}`);
      // 未确认素材里虽然写了 Kubernetes/数据治理，但不得因此被认作「有素材」
      if (!(run.json.materials?.excluded?.unconfirmed ?? []).includes("mat-unconf-1")) {
        fail("未确认素材不应参与匹配");
      }
      const md = readFileSync(run.json.file, "utf8");
      const pendingIdx = md.indexOf("## 待补充清单");
      if (pendingIdx < 0) fail("输出缺「待补充清单」小节");
      const body = md.slice(0, pendingIdx);
      const pendingSection = md.slice(pendingIdx).split("## 出处索引")[0];
      for (const keyword of ["Kubernetes", "数据治理", "Rust"]) {
        if (body.includes(keyword)) fail(`对不上的关键词被编造进正文：${keyword}`);
        if (!pendingSection.includes(`- ${keyword} —— JD 提及，已确认素材无对应内容`)) {
          fail(`待补充清单未列出缺项：${keyword}`);
        }
      }
      if ((run.json.trace ?? []).some((t) => /Kubernetes|数据治理|Rust/.test(t.text ?? ""))) {
        fail("trace 出现无素材出处的编造内容");
      }
      return "JD 关键词 Node.js 命中已确认素材；Kubernetes/数据治理/Rust 对不上 → 列「待补充清单」交人；正文不含缺项关键词、trace 无编造内容（未确认素材不参与匹配）";
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  // ── us-a-apply-executor：本地执行器代跑投递（真跑兄弟仓 fd-recruitment-mcp + fd-recruitment-bridge） ──
  "us-a-apply-executor.acc-a-apply-1": () => {
    const run = runExecutorScenario("acc-a-apply-1");
    const receipt = loadExecutorReceipt();
    assertExecutorReceipt1(receipt);
    const boundary = checkExecutorHonestBoundaries(receipt, run);
    return `pytest mcp(${run.mcpTestLine}) bridge(${run.bridgeTestLine})；${run.probeLine}；回执 ${EXECUTOR_RECEIPT}（${receipt.date}，mcp@${receipt.subjects["fd-recruitment-mcp"].commit.slice(0, 7)} / bridge@${receipt.subjects["fd-recruitment-bridge"].commit.slice(0, 7)}）；5 条诚实边界判据锁定（${boundary}）`;
  },
  "us-a-apply-executor.acc-a-apply-2": () => {
    const run = runExecutorScenario("acc-a-apply-2");
    const receipt = loadExecutorReceipt();
    assertExecutorReceipt2(receipt);
    const boundary = checkExecutorHonestBoundaries(receipt, run);
    return `pytest mcp(${run.mcpTestLine}) bridge(${run.bridgeTestLine})；${run.probeLine}；回执未确认/过期令牌拒绝与 unknown 不自动重试一致；5 条诚实边界判据锁定（${boundary}）`;
  },
  // ── us-h-org-choose-channels：组织内部招聘选通道组合（真跑 org-channels CLI） ──
  "us-h-org-choose-channels.acc-h-org-1": () => {
    const dir = mkdtempSync(path.join(tmpdir(), "career-org-channels-1-"));
    try {
      const dataDir = path.join(dir, "data");
      mkdirSync(dataDir, { recursive: true });
      writeFileSync(path.join(dataDir, "city-caliber.json"), JSON.stringify(ORG_CALIBER));
      writeFileSync(path.join(dataDir, "search.json"), JSON.stringify({ fetched_at: ORG_NOW, jobs: ORG_SEARCH_ROWS }));
      writeFileSync(path.join(dataDir, "commitments.json"), JSON.stringify({ commitments: ORG_COMMITMENT_ROWS }));
      const planFile = path.join(dir, "plan.json");
      writeFileSync(planFile, JSON.stringify(ORG_PLAN));
      const outFile = path.join(dir, "plan-report.json");
      const run = runOrgCli(["plan", "--input", planFile, "--data-dir", dataDir, "--now", ORG_NOW, "--out", outFile, "--json"]);
      if (run.status !== 0) fail(`plan 应成功：${run.stderr || run.stdout}`);
      const report = run.json;
      if (report?.schema !== "org-channels/v1" || report.ok !== true) fail(`plan 输出 schema/ok 不符：${JSON.stringify(report).slice(0, 200)}`);
      if (JSON.stringify(report.combinations) !== JSON.stringify({ platform: ["pos-backend"], commitment: ["pos-architect"] })) {
        fail(`通道组合建议不符：${JSON.stringify(report.combinations)}`);
      }
      const recById = Object.fromEntries((report.recommendations ?? []).map((r) => [r.positionId, r]));
      if (recById["pos-backend"]?.channel !== "platform" || recById["pos-architect"]?.channel !== "commitment") {
        fail(`按岗位性质的分配不符：${JSON.stringify(report.recommendations)}`);
      }
      if (!recById["pos-backend"]?.reasons?.length) fail("通道建议缺理由");
      for (const id of ["pos-backend", "pos-architect"]) {
        const cmp = report.comparisons?.[id];
        if (!cmp) fail(`缺岗位 ${id} 的通道比较`);
        if (cmp.comparable !== true || cmp.sameCaliber !== true) fail(`岗位 ${id} 两通道应同口径可比：${JSON.stringify(cmp).slice(0, 300)}`);
        if (!/^cc-[0-9a-f]{12}$/.test(cmp.caliberId ?? "")) fail(`岗位 ${id} 口径 id 非法：${cmp.caliberId}`);
        if (cmp.platform.caliberId !== cmp.caliberId || cmp.commitment.caliberId !== cmp.caliberId) fail(`岗位 ${id} 两通道口径 id 不一致`);
        for (const ch of ["platform", "commitment"]) {
          const c = cmp[ch].caliber;
          if (c.city !== "深圳" || c.currency !== "CNY" || c.period !== "month" || c.basis !== "gross" || c.scope !== "city-wide") {
            fail(`岗位 ${id} ${ch} 口径字段不符：${JSON.stringify(c)}`);
          }
        }
      }
      const backend = report.comparisons["pos-backend"];
      if (backend.platform.count !== 2) fail(`后端平台深圳记录应 2 条（上海排除）：${backend.platform.count}`);
      if (backend.platform.excluded?.[0]?.reason !== "city_mismatch") fail(`跨城记录未标 city_mismatch：${JSON.stringify(backend.platform.excluded)}`);
      if (backend.platform.salary?.mid !== 26000 || backend.commitment.salary?.mid !== 26000) fail(`后端薪资中位归一不符：${JSON.stringify(backend.platform.salary)} / ${JSON.stringify(backend.commitment.salary)}`);
      const architect = report.comparisons["pos-architect"];
      if (architect.platform.count !== 1 || architect.commitment.count !== 1) fail(`架构师两通道计数不符（上海承诺应排除）：${architect.platform.count}/${architect.commitment.count}`);
      if (architect.commitment.excluded?.[0]?.reason !== "city_mismatch") fail("跨城承诺记录未标 city_mismatch");
      if (architect.platform.salary?.mid !== 35000 || architect.commitment.salary?.mid !== 36000) fail("架构师薪资中位归一不符");
      if (architect.delta?.salaryMid !== 1000 || architect.delta?.salaryMidPct !== 2.86) fail(`两通道差值不符：${JSON.stringify(architect.delta)}`);
      if (architect.platform.vsCityP50Pct !== 0 || architect.commitment.vsCityP50Pct !== 2.86) fail(`对全市 p50 偏差不符：${architect.platform.vsCityP50Pct}/${architect.commitment.vsCityP50Pct}`);
      if (!existsSync(outFile)) fail("plan 未写出 --out 报告");
      if (JSON.stringify(JSON.parse(readFileSync(outFile, "utf8"))) !== JSON.stringify(report)) fail("--out 文件与 --json 输出不一致");
      return "通道组合建议（通用→平台/可验证交付→承诺）；两通道同城同岗同 CNY/month/gross 口径 id 一致可比；跨城记录排除；薪资归一+差值+对全市 p50 偏差一致";
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  "us-h-org-choose-channels.acc-h-org-2": () => {
    const dir = mkdtempSync(path.join(tmpdir(), "career-org-channels-2-"));
    try {
      const ledger = path.join(dir, "ledger.json");
      const history = path.join(dir, "history.json");
      const contractFile = path.join(dir, "contract.json");
      writeFileSync(contractFile, JSON.stringify(ORG_CONTRACT));
      const contractRun = runOrgCli([
        "contract",
        "--input",
        contractFile,
        "--ledger",
        ledger,
        "--history",
        history,
        "--now",
        ORG_NOW,
        "--json",
      ]);
      if (contractRun.status !== 0) fail(`contract 应成功：${contractRun.stderr || contractRun.stdout}`);
      const commitmentId = contractRun.json?.commitmentId;
      if (!/^cm-[0-9a-f]{12}$/.test(commitmentId ?? "")) fail(`立契未返回合法承诺 id：${commitmentId}`);
      if (contractRun.json.added !== true || contractRun.json.supplyAdded !== true) fail("首次立契应写账本并挂组织供给");
      const ledgerDoc = JSON.parse(readFileSync(ledger, "utf8"));
      const cm = ledgerDoc.commitments?.find((c) => c.id === commitmentId);
      if (!cm) fail("承诺未写入承诺登记账");
      if (cm.sourceId !== "org-supply:org-xunshu:commitment-market-audit") fail(`承诺缺组织供给溯源 sourceId：${cm.sourceId}`);
      if (cm.atRisk !== 200 || !cm.criteria?.every((c) => c.counterCase)) fail("承诺缺在险额或判据 counterCase");
      if (!(cm.deliver?.length > 0) || !(cm.refuse?.length > 0)) fail("承诺缺正反两面 deliver/refuse");

      // 重复立契幂等：同 id、不重复写
      const ledgerText = readFileSync(ledger, "utf8");
      const historyText = readFileSync(history, "utf8");
      const contractAgain = runOrgCli([
        "contract",
        "--input",
        contractFile,
        "--ledger",
        ledger,
        "--history",
        history,
        "--now",
        ORG_NOW,
        "--json",
      ]);
      if (contractAgain.status !== 0 || contractAgain.json?.commitmentId !== commitmentId || contractAgain.json?.added !== false) {
        fail(`重复立契应幂等返回原承诺：${contractAgain.stdout}`);
      }
      if (readFileSync(ledger, "utf8") !== ledgerText || readFileSync(history, "utf8") !== historyText) {
        fail("重复立契不应重写账本/履历");
      }

      // 立契缺 counterCase：拒绝且不落账
      const badFile = path.join(dir, "bad-contract.json");
      writeFileSync(badFile, JSON.stringify({ ...ORG_CONTRACT, criteria: [{ criterion: "no-counter-case", kind: "check" }] }));
      const badRun = runOrgCli([
        "contract",
        "--input",
        badFile,
        "--ledger",
        path.join(dir, "bad-ledger.json"),
        "--history",
        path.join(dir, "bad-history.json"),
        "--json",
      ]);
      if (badRun.status !== 1 || badRun.error?.code !== "COUNTERCASE_REQUIRED") {
        fail(`缺 counterCase 应拒绝 COUNTERCASE_REQUIRED：${badRun.status} ${badRun.stderr}`);
      }
      if (existsSync(path.join(dir, "bad-ledger.json")) || existsSync(path.join(dir, "bad-history.json"))) {
        fail("立契被拒不得写账本/履历");
      }

      // 履约登记 → 进承诺登记账裁决 + 组织供给履历
      const fulfillFile = path.join(dir, "fulfill.json");
      writeFileSync(fulfillFile, JSON.stringify({ ...ORG_FULFILL, commitmentId }));
      const fulfillRun = runOrgCli([
        "fulfill",
        "--input",
        fulfillFile,
        "--ledger",
        ledger,
        "--history",
        history,
        "--now",
        ORG_NOW,
        "--json",
      ]);
      if (fulfillRun.status !== 0) fail(`fulfill 应成功：${fulfillRun.stderr || fulfillRun.stdout}`);
      const f = fulfillRun.json?.fulfillment ?? {};
      if (!/^sf-[0-9a-f]{12}$/.test(f.id ?? "")) fail(`履约记录 id 非法：${f.id}`);
      if (f.orgId !== "org-xunshu" || f.capability !== "commitment-market-audit") fail(`履约记录缺组织/能力：${JSON.stringify(f)}`);
      if (f.commitmentId !== commitmentId || f.state !== "pass") fail("履约记录缺承诺 id 或状态");
      if (f.criterionVersions?.["audit-report-landed"] !== 1 || f.criterionVersions?.["rerun-passed"] !== 1) {
        fail(`履约记录缺判据版本快照：${JSON.stringify(f.criterionVersions)}`);
      }
      if (f.date !== "2026-12-28" || f.verdictBy !== "judge-li" || !Array.isArray(f.evidence) || f.evidence.length !== 1) {
        fail("履约记录缺日期/裁决者/证据");
      }
      const fulfillAgain = runOrgCli([
        "fulfill",
        "--input",
        fulfillFile,
        "--ledger",
        ledger,
        "--history",
        history,
        "--now",
        ORG_NOW,
        "--json",
      ]);
      if (fulfillAgain.status !== 0 || fulfillAgain.json?.added !== false || fulfillAgain.json?.fulfillmentAdded !== false) {
        fail("重复履约应幂等返回原记录");
      }

      const historyRun = runOrgCli(["history", "--history", history, "--ledger", ledger, "--org", "org-xunshu", "--json"]);
      if (historyRun.status !== 0) fail(`history 应成功：${historyRun.stderr || historyRun.stdout}`);
      const counts = historyRun.json?.counts ?? {};
      if (counts.supplies !== 1 || counts.fulfillments !== 1 || counts.pass !== 1 || counts.current !== 1 || counts.stale !== 0) {
        fail(`组织供给履历计数不符：${JSON.stringify(counts)}`);
      }
      const rec = historyRun.json.fulfillments?.[0] ?? {};
      if (rec.commitmentId !== commitmentId || rec.standing !== "current") fail("组织供给履历读面内容不符");
      const ledgerAfter = JSON.parse(readFileSync(ledger, "utf8"));
      if (!ledgerAfter.verdicts?.some((v) => v.id === fulfillRun.json.verdictId && v.state === "pass")) {
        fail("履约裁决未写入承诺登记账");
      }
      return "组织供给走承诺市场立契（deliver/refuse+criteria counterCase+deadline+atRisk，缺 counterCase 拒绝不落账，重复幂等）；履约裁决入登记账并计入组织供给履历（org/capability/承诺 id/判据版本/证据/日期，幂等，读面 current）";
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  // ── us-h-recruiter-write-commitment：招聘方立可裁承诺（真跑 recruiter-commitment CLI） ──
  "us-h-recruiter-write-commitment.acc-h-commit-1": () => {
    const dir = mkdtempSync(path.join(tmpdir(), "career-recruiter-commit-1-"));
    try {
      const draftFile = path.join(dir, "draft.json");
      writeFileSync(draftFile, JSON.stringify(RECRUITER_DRAFT, null, 2));

      // deliver/refuse 正反两面逐条可编辑：set 只改指定条，另一面与同面其他条不动
      const e1 = runRecruiterCli([
        "edit",
        "--draft",
        draftFile,
        "--side",
        "deliver",
        "--action",
        "set",
        "--index",
        "0",
        "--text",
        "终稿：交付岗位说明书与上架清单",
        "--json",
      ]);
      if (e1.status !== 0) fail(`edit deliver 应成功：${e1.stderr || e1.stdout}`);
      if (e1.json?.before !== RECRUITER_DRAFT.deliver[0] || e1.json?.after !== "终稿：交付岗位说明书与上架清单") {
        fail(`deliver[0] 逐条编辑前后不符：${JSON.stringify(e1.json).slice(0, 200)}`);
      }
      if (e1.json.draft.deliver[1] !== RECRUITER_DRAFT.deliver[1]) fail("编辑 deliver[0] 不应改 deliver[1]");
      if (JSON.stringify(e1.json.draft.refuse) !== JSON.stringify(RECRUITER_DRAFT.refuse)) fail("编辑 deliver 不应改 refuse");

      const e2 = runRecruiterCli([
        "edit",
        "--draft",
        draftFile,
        "--side",
        "refuse",
        "--action",
        "set",
        "--index",
        "1",
        "--text",
        "终稿：不代签劳动合同",
        "--json",
      ]);
      if (e2.status !== 0) fail(`edit refuse 应成功：${e2.stderr || e2.stdout}`);
      if (e2.json?.before !== RECRUITER_DRAFT.refuse[1] || e2.json?.after !== "终稿：不代签劳动合同") {
        fail(`refuse[1] 逐条编辑前后不符：${JSON.stringify(e2.json).slice(0, 200)}`);
      }
      if (e2.json.draft.refuse[0] !== RECRUITER_DRAFT.refuse[0]) fail("编辑 refuse[1] 不应改 refuse[0]");
      if (e2.json.draft.deliver[0] !== "终稿：交付岗位说明书与上架清单") fail("编辑 refuse 不应改 deliver");

      const e3 = runRecruiterCli([
        "edit",
        "--draft",
        draftFile,
        "--side",
        "refuse",
        "--action",
        "add",
        "--text",
        "终稿：不做未列入范围的部署",
        "--json",
      ]);
      if (e3.status !== 0 || e3.json?.index !== 2 || e3.json?.draft?.refuse?.length !== 3) {
        fail(`refuse 追加一条失败：${e3.stderr || e3.stdout}`);
      }
      const e4 = runRecruiterCli([
        "edit",
        "--draft",
        draftFile,
        "--side",
        "refuse",
        "--action",
        "remove",
        "--index",
        "0",
        "--json",
      ]);
      if (e4.status !== 0 || e4.json?.before !== RECRUITER_DRAFT.refuse[0]) fail(`refuse 删除一条失败：${e4.stderr || e4.stdout}`);

      const edited = JSON.parse(readFileSync(draftFile, "utf8"));
      if (edited.deliver[0] !== "终稿：交付岗位说明书与上架清单" || edited.deliver[1] !== RECRUITER_DRAFT.deliver[1]) {
        fail(`编辑后的 deliver 不符：${JSON.stringify(edited.deliver)}`);
      }
      if (JSON.stringify(edited.refuse) !== JSON.stringify(["终稿：不代签劳动合同", "终稿：不做未列入范围的部署"])) {
        fail(`编辑后的 refuse 不符：${JSON.stringify(edited.refuse)}`);
      }

      // 审定通过：正反面+每条判据 counterCase+期限+在险额
      const reviewOut = path.join(dir, "review.json");
      const reviewed = runRecruiterCli(["review", "--input", draftFile, "--out", reviewOut, "--json"]);
      if (reviewed.status !== 0) fail(`review 应通过：${reviewed.stderr || reviewed.stdout}`);
      if (reviewed.json?.ok !== true || reviewed.json?.status !== "approved") {
        fail(`审定应 approved：${JSON.stringify(reviewed.json).slice(0, 200)}`);
      }
      for (const key of ["deliver", "refuse", "criteria", "counterCases", "deadline", "atRisk"]) {
        if (reviewed.json.checks?.[key] !== true) fail(`审定 checks.${key} 应为 true`);
      }
      if (JSON.stringify(reviewed.json.draft.deliver) !== JSON.stringify(edited.deliver)) fail("审定输出未反映逐条编辑后的 deliver");
      if (JSON.stringify(reviewed.json.draft.refuse) !== JSON.stringify(edited.refuse)) fail("审定输出未反映逐条编辑后的 refuse");
      if (!reviewed.json.draft.criteria.every((c) => typeof c.counterCase === "string" && c.counterCase.trim() !== "")) {
        fail("审定输出判据缺 counterCase");
      }
      if (reviewed.json.draft.deadline !== "2027-02-15T00:00:00.000Z" || reviewed.json.draft.atRisk !== 300) {
        fail(`审定输出期限/在险额不符：${reviewed.json.draft.deadline}/${reviewed.json.draft.atRisk}`);
      }
      if (JSON.stringify(JSON.parse(readFileSync(reviewOut, "utf8"))) !== JSON.stringify(reviewed.json)) {
        fail("review --out 与 --json 输出不一致");
      }

      // 每条判据带 counterCase：写不出的被拒并点名
      const badCounter = cloneRecruiterDraft();
      delete badCounter.criteria[1].counterCase;
      const badCounterFile = path.join(dir, "bad-counter.json");
      writeFileSync(badCounterFile, JSON.stringify(badCounter));
      const badReview = runRecruiterCli(["review", "--input", badCounterFile, "--json"]);
      if (badReview.status !== 1) fail(`缺 counterCase 应 exit 1：${badReview.status} ${badReview.stderr}`);
      if (
        badReview.json?.ok !== false ||
        badReview.json?.status !== "refused" ||
        badReview.json?.code !== "COUNTERCASE_REQUIRED"
      ) {
        fail(`缺 counterCase 应 refused/COUNTERCASE_REQUIRED：${JSON.stringify(badReview.json).slice(0, 200)}`);
      }
      if (!badReview.json.missing?.includes("criteria[1].counterCase")) {
        fail(`missing 未点名 criteria[1].counterCase：${JSON.stringify(badReview.json.missing)}`);
      }
      if (
        badReview.json.rejectedCriteria?.[0]?.index !== 1 ||
        badReview.json.rejectedCriteria?.[0]?.criterion !== "rerun-passed" ||
        badReview.json.rejectedCriteria?.[0]?.code !== "COUNTERCASE_REQUIRED"
      ) {
        fail(`rejectedCriteria 未点名写不出反例的判据：${JSON.stringify(badReview.json.rejectedCriteria)}`);
      }

      // 期限与在险额必填：缺任一 refused 点名
      const noMoney = cloneRecruiterDraft();
      delete noMoney.deadline;
      delete noMoney.atRisk;
      const noMoneyFile = path.join(dir, "no-money.json");
      writeFileSync(noMoneyFile, JSON.stringify(noMoney));
      const noMoneyReview = runRecruiterCli(["review", "--input", noMoneyFile, "--json"]);
      if (noMoneyReview.status !== 1 || noMoneyReview.json?.ok !== false || noMoneyReview.json?.status !== "refused") {
        fail(`缺期限/在险额应 refused：${noMoneyReview.stderr || noMoneyReview.stdout}`);
      }
      if (!noMoneyReview.json.missing?.includes("deadline") || !noMoneyReview.json.missing?.includes("atRisk")) {
        fail(`期限/在险额未点名必填：${JSON.stringify(noMoneyReview.json?.missing)}`);
      }
      if (noMoneyReview.json.checks?.deadline !== false || noMoneyReview.json.checks?.atRisk !== false) {
        fail("缺期限/在险额 checks 应为 false");
      }

      // 审定不通过的草案不得立契/写账本
      const ledger = path.join(dir, "ledger.json");
      const badIssue = runRecruiterCli(["issue", "--draft", badCounterFile, "--ledger", ledger, "--now", RECRUITER_NOW, "--json"]);
      if (badIssue.status !== 1 || badIssue.json?.issued !== false) fail("缺 counterCase 的草案不得立契");
      if (existsSync(ledger)) fail("审定不通过不得写账本");

      // 审定通过 → 立契入账 cm-*（幂等）
      const issueOut = path.join(dir, "issued.json");
      const issued = runRecruiterCli([
        "issue",
        "--draft",
        draftFile,
        "--ledger",
        ledger,
        "--now",
        RECRUITER_NOW,
        "--out",
        issueOut,
        "--json",
      ]);
      if (issued.status !== 0) fail(`issue 应成功：${issued.stderr || issued.stdout}`);
      if (!/^cm-[0-9a-f]{12}$/.test(issued.json?.commitmentId ?? "")) fail(`承诺 id 非法：${issued.json?.commitmentId}`);
      const cm = issued.json.commitment ?? {};
      if (JSON.stringify(cm.deliver) !== JSON.stringify(edited.deliver) || JSON.stringify(cm.refuse) !== JSON.stringify(edited.refuse)) {
        fail("立契未带逐条编辑后的 deliver/refuse");
      }
      if (!cm.criteria?.every((c) => c.counterCase)) fail("立契承诺判据缺 counterCase");
      if (cm.deadline !== "2027-02-15T00:00:00.000Z" || cm.atRisk !== 300) fail("立契承诺缺期限/在险额");
      if (JSON.stringify(cm.criteriaVersion) !== JSON.stringify({ "deliverable-landed": 1, "rerun-passed": 1 })) {
        fail(`判据版本不符：${JSON.stringify(cm.criteriaVersion)}`);
      }
      const ledgerDoc = JSON.parse(readFileSync(ledger, "utf8"));
      if (ledgerDoc.commitments?.length !== 1 || ledgerDoc.criteria?.length !== 2) fail("承诺/判据未正确写入登记账");
      if (JSON.stringify(JSON.parse(readFileSync(issueOut, "utf8"))) !== JSON.stringify(issued.json)) {
        fail("issue --out 与 --json 输出不一致");
      }
      const ledgerText = readFileSync(ledger, "utf8");
      const again = runRecruiterCli([
        "issue",
        "--draft",
        draftFile,
        "--ledger",
        ledger,
        "--now",
        RECRUITER_LATER,
        "--json",
      ]);
      if (again.status !== 0 || again.json?.added !== false || again.json?.commitmentId !== issued.json.commitmentId) {
        fail("重复立契应幂等返回原承诺");
      }
      if (readFileSync(ledger, "utf8") !== ledgerText) fail("重复立契不应重写账本");
      return "审定承诺：deliver/refuse 逐条可编辑（set/add/remove）且互不影响；每条判据带 counterCase（写不出拒 COUNTERCASE_REQUIRED 并点名）；期限与在险额必填（缺项 refused 点名）；通过后立契入账 cm-*（幂等，拒绝不落账）";
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  "us-h-recruiter-write-commitment.acc-h-commit-2": () => {
    const dir = mkdtempSync(path.join(tmpdir(), "career-recruiter-commit-2-"));
    try {
      const draftFile = path.join(dir, "draft.json");
      writeFileSync(draftFile, JSON.stringify(RECRUITER_DRAFT));
      const ledger = path.join(dir, "ledger.json");
      const issued = runRecruiterCli([
        "issue",
        "--draft",
        draftFile,
        "--ledger",
        ledger,
        "--now",
        RECRUITER_NOW,
        "--json",
      ]);
      if (issued.status !== 0) fail(`issue 应成功：${issued.stderr || issued.stdout}`);
      const oldId = issued.json?.commitmentId;
      if (!/^cm-[0-9a-f]{12}$/.test(oldId ?? "")) fail(`承诺 id 非法：${oldId}`);

      // 给老承诺登记一条裁决（复用 commitment-ledger CLI 真跑）
      const verdict = runLedger([
        "register-verdict",
        "--ledger",
        ledger,
        "--data",
        JSON.stringify({
          commitmentId: oldId,
          state: "pass",
          verdictBy: "judge-li",
          evidence: [{ ref: "file:reports/commitment-review.md" }],
          decidedAt: "2026-12-28T06:30:00.000Z",
        }),
        "--json",
      ]);
      if (!/^v-[0-9a-f]{12}$/.test(verdict?.id ?? "")) fail(`裁决未登记：${JSON.stringify(verdict).slice(0, 200)}`);
      const ledgerBefore = readFileSync(ledger, "utf8");

      // 发出后想改判据 → 拒绝并提示「想换判据 = 重新立一份承诺」，账本零改动
      const changesFile = path.join(dir, "changes.json");
      writeFileSync(
        changesFile,
        JSON.stringify({
          changes: {
            criteria: [
              {
                criterion: "deliverable-landed",
                kind: "artifact-landed",
                statement: "改判据",
                counterCase: "只交半成品",
              },
            ],
          },
        }),
      );
      const amended = runRecruiterCli([
        "amend",
        "--ledger",
        ledger,
        "--commitment",
        oldId,
        "--input",
        changesFile,
        "--json",
      ]);
      if (amended.status !== 1) fail(`改判据应被拒 exit 1：${amended.status} ${amended.stderr}`);
      if (
        amended.json?.ok !== false ||
        amended.json?.status !== "rejected" ||
        amended.json?.code !== "CRITERIA_FROZEN_AFTER_ISSUE"
      ) {
        fail(`改判据拒绝结构不符：${JSON.stringify(amended.json).slice(0, 200)}`);
      }
      if (!String(amended.json.message ?? "").includes("想换判据 = 重新立一份承诺")) {
        fail(`未提示「想换判据 = 重新立一份承诺」：${amended.json?.message}`);
      }
      if (amended.json.requiresNewCommitment !== true || amended.json.rejected !== true) {
        fail("拒绝结果缺 requiresNewCommitment/rejected");
      }
      if (amended.json.original?.id !== oldId || amended.json.original?.criteria?.length !== 2) {
        fail("拒绝结果缺老承诺原判据快照");
      }
      if (amended.json.original.verdicts?.length !== 1 || amended.json.original.verdicts[0].id !== verdict.id) {
        fail("拒绝结果缺老承诺原裁决快照");
      }
      if (JSON.stringify(amended.json.original.criteriaVersion) !== JSON.stringify({ "deliverable-landed": 1, "rerun-passed": 1 })) {
        fail(`老承诺判据版本不符：${JSON.stringify(amended.json.original.criteriaVersion)}`);
      }
      if (readFileSync(ledger, "utf8") !== ledgerBefore) fail("改判据被拒后账本被改动（老承诺/裁决应原样留存）");

      // 读面核对：老承诺带原判据与裁决留存
      const view = runLedger(["read", "--ledger", ledger, "--commitment", oldId, "--json"]);
      const cm = view.commitments?.[0];
      if (!cm || cm.criteria?.length !== 2 || !cm.criteria.every((c) => c.counterCase)) {
        fail("老承诺原判据未留存");
      }
      const oldCrit = cm.criteria.find((c) => c.criterion === "deliverable-landed");
      if (oldCrit?.counterCase !== "只有口头承诺没有落盘交付物") fail(`老承诺判据被改写：${JSON.stringify(oldCrit)}`);
      if (cm.verdicts?.length !== 1 || cm.verdicts[0].id !== verdict.id || cm.verdicts[0].state !== "pass") {
        fail("老承诺裁决未留存");
      }
      if (JSON.stringify(cm.verdicts[0].criterionVersions) !== JSON.stringify({ "deliverable-landed": 1, "rerun-passed": 1 })) {
        fail("老裁决判据版本快照被改动");
      }

      // 换判据只能重新立一份承诺：新 cm-* 入账，老承诺与老裁决原样并存
      const newDraft = cloneRecruiterDraft();
      newDraft.criteria[0].counterCase = "只交半成品";
      newDraft.criteria.push({
        criterion: "reference-checked",
        kind: "reference-checked",
        statement: "至少一位推荐人可联系",
        counterCase: "推荐人无法联系",
      });
      const newDraftFile = path.join(dir, "new-draft.json");
      writeFileSync(newDraftFile, JSON.stringify(newDraft));
      const restated = runRecruiterCli([
        "restate",
        "--ledger",
        ledger,
        "--supersedes",
        oldId,
        "--draft",
        newDraftFile,
        "--now",
        RECRUITER_LATER,
        "--json",
      ]);
      if (restated.status !== 0) fail(`restate 应成功：${restated.stderr || restated.stdout}`);
      if (restated.json?.status !== "restated" || restated.json?.supersedes !== oldId) {
        fail(`restate 结构不符：${JSON.stringify(restated.json).slice(0, 200)}`);
      }
      const newId = restated.json.newCommitmentId;
      if (!/^cm-[0-9a-f]{12}$/.test(newId ?? "") || newId === oldId) fail(`重新立契应产生新承诺 id：${newId}`);
      const finalLedger = JSON.parse(readFileSync(ledger, "utf8"));
      if (finalLedger.commitments?.length !== 2) fail(`老+新承诺应同时留存：${finalLedger.commitments?.length}`);
      const oldAfter = finalLedger.commitments.find((c) => c.id === oldId);
      const newAfter = finalLedger.commitments.find((c) => c.id === newId);
      if (!oldAfter || !newAfter) fail("老/新承诺缺一");
      if (JSON.stringify(oldAfter.criteriaVersion) !== JSON.stringify({ "deliverable-landed": 1, "rerun-passed": 1 })) {
        fail("重新立契改动了老承诺判据版本");
      }
      if (oldAfter.criteria.find((c) => c.criterion === "deliverable-landed")?.counterCase !== "只有口头承诺没有落盘交付物") {
        fail("重新立契改动了老承诺原判据");
      }
      if (finalLedger.verdicts?.length !== 1 || finalLedger.verdicts[0].commitmentId !== oldId) {
        fail("老裁决未留存");
      }
      if (JSON.stringify(newAfter.criteriaVersion) !== JSON.stringify({ "deliverable-landed": 1, "reference-checked": 1, "rerun-passed": 1 })) {
        fail(`新承诺判据版本不符：${JSON.stringify(newAfter.criteriaVersion)}`);
      }
      return "承诺发出后改判据被拒（CRITERIA_FROZEN_AFTER_ISSUE，提示「想换判据 = 重新立一份承诺」），账本零改动、老承诺带原判据与原裁决留存；restate 重新立契得新 cm-*，老承诺与老裁决原样并存";
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  // ── us-a-verdict-evaluate：按冻结判据逐条求值裁决（非执行者视角，真实命令输出锚） ──
  "us-a-verdict-evaluate.acc-a-verdict-1": () => {
    const dir = mkdtempSync(path.join(tmpdir(), "verdict-evaluate-probe-"));
    try {
      const verdictCli = path.join(ROOT, "scripts/verdict-evaluate.mjs");
      const ledger = path.join(dir, "ledger.json");
      const cm = runLedger([
        "register-commitment",
        "--ledger",
        ledger,
        "--data",
        JSON.stringify({
          deliver: ["一份带证据的周报"],
          refuse: ["不写生产"],
          criteria: [
            { criterion: "deliverable-landed", version: 1, kind: "artifact-landed", statement: "交付物落盘", counterCase: "只有口头承诺" },
            { criterion: "rerun-passed", version: 1, kind: "rerun-pass" },
            { criterion: "self-reported", version: 1, kind: "self-report" },
            { criterion: "reference-checked", version: 1, kind: "reference" },
          ],
          deadline: "2027-01-15T00:00:00Z",
          atRisk: 100,
        }),
        "--json",
      ]);
      const inputFile = path.join(dir, "eval-input.json");
      writeFileSync(
        inputFile,
        JSON.stringify({
          trigger: "deadline",
          verdictBy: "verdict-agent-1",
          executor: "candidate-li",
          observations: [
            { criterion: "deliverable-landed", outcome: "met", evidence: [{ ref: "path:deliverables/weekly.md", by: "independent-reviewer" }] },
            { criterion: "rerun-passed", outcome: "not-met", evidence: [{ ref: "command:node scripts/verify.mjs", by: "independent-reviewer" }] },
            { criterion: "self-reported", outcome: "met", evidence: [{ ref: "note:done", by: "candidate-li" }] },
          ],
        }),
      );
      const runEval = (extra, now) =>
        spawnSync(
          process.execPath,
          [verdictCli, "evaluate", "--ledger", ledger, "--commitment", cm.id, "--input", inputFile, "--now", now, ...extra, "--json"],
          { cwd: ROOT, encoding: "utf8", timeout: 30_000 },
        );
      // 承诺到期触发（now >= deadline）
      const r = runEval([], "2027-01-16T00:00:00.000Z");
      if (r.status !== 0) fail(`到期求值应成功：status=${r.status} stderr=${r.stderr}`);
      const out = JSON.parse(r.stdout);
      const byName = Object.fromEntries((out.criteria ?? []).map((c) => [c.criterion, c]));
      if (out.state !== "fail") fail(`有一条判据 fail，整体应为 fail：${out.state}`);
      if (out.trigger !== "deadline" || out.evaluatedAt !== "2027-01-16T00:00:00.000Z") {
        fail(`触发/求值时间不符：${JSON.stringify({ trigger: out.trigger, evaluatedAt: out.evaluatedAt })}`);
      }
      if (byName["deliverable-landed"]?.state !== "pass") fail(`deliverable-landed 应为 pass：${JSON.stringify(byName["deliverable-landed"])}`);
      if (byName["deliverable-landed"]?.evidence?.[0]?.ref !== "path:deliverables/weekly.md") fail("pass 判据缺证据引用");
      if (byName["rerun-passed"]?.state !== "fail") fail(`rerun-passed 应为 fail：${JSON.stringify(byName["rerun-passed"])}`);
      if (byName["rerun-passed"]?.evidence?.[0]?.ref !== "command:node scripts/verify.mjs") fail("fail 判据缺证据引用");
      const selfRep = byName["self-reported"];
      if (selfRep?.state !== "undecidable") fail(`执行者自评不应计入（应 undecidable）：${JSON.stringify(selfRep)}`);
      if ((selfRep?.evidence ?? []).length !== 0) fail("执行者自评不得进入采纳证据");
      if (!(selfRep?.excludedEvidence ?? []).some((e) => e.reason === "executor-self-assessment" && e.by === "candidate-li")) {
        fail(`自评应被剔除到 excludedEvidence：${JSON.stringify(selfRep?.excludedEvidence)}`);
      }
      if (!(selfRep?.missing ?? []).includes("criterion:self-reported:independent-evidence")) {
        fail(`自评-only 判据 missing 应点名独立证据：${JSON.stringify(selfRep?.missing)}`);
      }
      const ref = byName["reference-checked"];
      if (ref?.state !== "undecidable" || !(ref?.missing ?? []).includes("criterion:reference-checked:observation-missing")) {
        fail(`缺观测判据应 undecidable 且 missing 点名：${JSON.stringify(ref)}`);
      }
      if ((out.evidence ?? []).some((e) => e.by === "candidate-li" || e.ref === "note:done")) fail("整体 evidence 混入执行者自评");
      if (!(out.missing ?? []).includes("criterion:self-reported:independent-evidence")) fail("整体 missing 缺自评判据点名");

      // 候选方声明完成（未到期）触发：一份只含 1 条判据的承诺全部 pass → 整体 pass
      const cmPass = runLedger([
        "register-commitment",
        "--ledger",
        ledger,
        "--data",
        JSON.stringify({
          deliver: ["一份可复跑产物"],
          refuse: ["不发布"],
          criteria: [{ criterion: "landed", version: 1, kind: "artifact-landed" }],
          deadline: "2027-01-15T00:00:00Z",
          atRisk: 10,
        }),
        "--json",
      ]);
      const passInput = path.join(dir, "eval-pass-input.json");
      writeFileSync(
        passInput,
        JSON.stringify({
          trigger: "declared-done",
          declaredBy: "candidate-li",
          verdictBy: "verdict-agent-1",
          executor: "candidate-li",
          observations: [
            { criterion: "landed", outcome: "met", evidence: [{ ref: "path:out/landed.txt", by: "independent-reviewer" }] },
          ],
        }),
      );
      const rPass = spawnSync(
        process.execPath,
        [verdictCli, "evaluate", "--ledger", ledger, "--commitment", cmPass.id, "--input", passInput, "--now", "2027-01-01T00:00:00.000Z", "--json"],
        { cwd: ROOT, encoding: "utf8", timeout: 30_000 },
      );
      if (rPass.status !== 0) fail(`候选方声明完成触发求值应成功：status=${rPass.status} stderr=${rPass.stderr}`);
      const outPass = JSON.parse(rPass.stdout);
      if (outPass.trigger !== "declared-done" || outPass.state !== "pass") {
        fail(`候选方声明完成触发应可得 pass：${JSON.stringify({ trigger: outPass.trigger, state: outPass.state })}`);
      }

      // 未到期且无声明 → 拒绝求值（exit 1）
      const notDue = runEval([], "2027-01-01T00:00:00.000Z");
      if (notDue.status !== 1 || !/EVALUATE_NOT_TRIGGERED/.test(notDue.stderr)) {
        fail(`未到期且无声明应 EVALUATE_NOT_TRIGGERED：status=${notDue.status} stderr=${notDue.stderr}`);
      }

      // 执行者与裁决者分离：verdictBy 不得等于 executor
      const selfJudge = runEval(["--verdict-by", "candidate-li"], "2027-01-16T00:00:00.000Z");
      if (selfJudge.status !== 1 || !/EVALUATOR_IS_EXECUTOR/.test(selfJudge.stderr)) {
        fail(`裁决者即执行者应 EVALUATOR_IS_EXECUTOR：status=${selfJudge.status} stderr=${selfJudge.stderr}`);
      }

      // --register 入账：v-* 裁决带整体 state、证据引用与缺失清单
      const reg = runEval(["--register"], "2027-01-16T00:00:00.000Z");
      if (reg.status !== 0) fail(`--register 求值应成功：${reg.stderr}`);
      const regOut = JSON.parse(reg.stdout);
      if (!/^v-[0-9a-f]{12}$/.test(regOut.registered?.id ?? "")) fail(`裁决未返回 v-* id：${JSON.stringify(regOut.registered)}`);
      if (regOut.registered?.added !== true || regOut.registered?.state !== "fail") fail("首次登记裁决应 added=true/state=fail");
      const view = runLedger(["read", "--ledger", ledger, "--commitment", cm.id, "--json"]);
      const v = (view.verdicts ?? []).find((x) => x.id === regOut.registered.id);
      if (!v || v.state !== "fail" || v.verdictBy !== "verdict-agent-1") fail(`读面裁决记录不符：${JSON.stringify(v)}`);
      if (!(v.evidence ?? []).some((e) => e.ref === "path:deliverables/weekly.md")) fail("入账裁决缺证据引用");
      if (!(v.missing ?? []).some((m) => m.includes("criterion:self-reported:independent-evidence"))) fail("入账裁决缺缺失清单");
      const versions = JSON.stringify(v.criterionVersions);
      if (versions !== JSON.stringify({ "deliverable-landed": 1, "reference-checked": 1, "rerun-passed": 1, "self-reported": 1 })) {
        fail(`入账裁决判据版本快照不符：${versions}`);
      }
      return "到期/声明完成触发求值逐条三态+证据引用；执行者自评被剔除且 missing 点名；未到期拒绝、裁决者≠执行者、--register 入账 v-*";
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  "us-a-verdict-evaluate.acc-a-verdict-2": () => {
    const dir = mkdtempSync(path.join(tmpdir(), "verdict-evaluate-unreadable-probe-"));
    try {
      const verdictCli = path.join(ROOT, "scripts/verdict-evaluate.mjs");
      const ledger = path.join(dir, "ledger.json");
      const cm = runLedger([
        "register-commitment",
        "--ledger",
        ledger,
        "--data",
        JSON.stringify({
          deliver: ["一份带证据的交付"],
          refuse: ["不写生产"],
          criteria: [
            { criterion: "deliverable-landed", version: 1, kind: "artifact-landed" },
            { criterion: "rerun-passed", version: 1, kind: "rerun-pass" },
          ],
          deadline: "2027-01-15T00:00:00Z",
          atRisk: 100,
        }),
        "--json",
      ]);
      const goodData = path.join(dir, "rerun-data.json");
      writeFileSync(
        goodData,
        JSON.stringify({ outcome: "met", evidence: [{ ref: "path:reports/rerun.json", by: "independent-ci" }] }),
      );
      const missingData = path.join(dir, "deliverable-data.json"); // 故意不创建 → 读不到
      const inputFile = path.join(dir, "eval-input.json");
      writeFileSync(
        inputFile,
        JSON.stringify({
          trigger: "deadline",
          verdictBy: "verdict-agent-2",
          executor: "candidate-li",
          observations: [
            {
              criterion: "deliverable-landed",
              dataFile: missingData,
              outcome: "met",
              evidence: [{ ref: "note:trust-me", by: "independent-reviewer" }],
            },
            { criterion: "rerun-passed", dataFile: goodData },
          ],
        }),
      );
      const r = spawnSync(
        process.execPath,
        [verdictCli, "evaluate", "--ledger", ledger, "--commitment", cm.id, "--input", inputFile, "--now", "2027-01-16T00:00:00.000Z", "--register", "--json"],
        { cwd: ROOT, encoding: "utf8", timeout: 30_000 },
      );
      if (r.status !== 0) fail(`数据读不到时求值应完成（exit 0）：status=${r.status} stderr=${r.stderr}`);
      const out = JSON.parse(r.stdout);
      const byName = Object.fromEntries((out.criteria ?? []).map((c) => [c.criterion, c]));
      const unreadable = byName["deliverable-landed"];
      if (unreadable?.state !== "undecidable") {
        fail(`数据读不到的判据必须是 undecidable（不是 fail 不是 pass）：${JSON.stringify(unreadable)}`);
      }
      if ((unreadable.evidence ?? []).length !== 0) fail("数据读不到时自述的证据不得被采信");
      const detail = (unreadable.missing ?? []).find((m) => m.startsWith("criterion:deliverable-landed:data-unreadable("));
      if (!detail) fail(`缺失清单未点名 data-unreadable：${JSON.stringify(unreadable.missing)}`);
      if (!detail.includes(missingData)) fail(`缺失清单未点名缺哪个文件：${detail}`);
      if (!detail.includes("ENOENT")) fail(`缺失清单未点名错误：${detail}`);
      if (byName["rerun-passed"]?.state !== "pass") fail(`数据可读的判据应正常 pass：${JSON.stringify(byName["rerun-passed"])}`);
      if (out.state !== "undecidable") fail(`有判据 undecidable 且无 fail 时整体必须是 undecidable：${out.state}`);
      if (!/^v-[0-9a-f]{12}$/.test(out.registered?.id ?? "")) fail(`undecidable 裁决也应能登记 v-*：${JSON.stringify(out.registered)}`);
      const view = runLedger(["read", "--ledger", ledger, "--json"]);
      const v = (view.verdicts ?? []).find((x) => x.id === out.registered.id);
      if (!v || v.state !== "undecidable") fail(`入账裁决 state 应为 undecidable：${JSON.stringify(v)}`);
      if (!(v.missing ?? []).some((m) => m.startsWith("criterion:deliverable-landed:data-unreadable("))) {
        fail("入账裁决 missing 未点名读不到数据");
      }
      return "dataFile 读不到 → 该项 undecidable（非 fail 非 pass）且缺失清单点名缺文件+错误；整体 undecidable 入账 v-*";
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  // ── us-h-arbiter-rerun-verdict：仲裁者按判据版本复跑裁决（真跑 verdict-rerun CLI） ──
  "us-h-arbiter-rerun-verdict.acc-h-arbiter-1": () => {
    const dir = mkdtempSync(path.join(tmpdir(), "career-arbiter-rerun-1-"));
    try {
      const ledger = path.join(dir, "ledger.json");
      const cm = runLedger([
        "register-commitment",
        "--ledger",
        ledger,
        "--data",
        JSON.stringify({
          deliver: ["一份周报草稿"],
          refuse: ["不写生产"],
          criteria: [
            { criterion: "weekly-report", version: 1, kind: "report-landed", statement: "周报已落盘并可读" },
            { criterion: "tests-green", version: 1, kind: "tests-pass" },
          ],
          deadline: "2027-06-30T00:00:00Z",
          atRisk: 50,
          executorKind: "human-with-agents",
        }),
        "--json",
      ]);
      const old = runLedger([
        "register-verdict",
        "--ledger",
        ledger,
        "--data",
        JSON.stringify({
          commitmentId: cm.id,
          state: "pass",
          verdictBy: "arbiter-alice",
          criterionVersions: { "tests-green": 1, "weekly-report": 1 },
          evidence: [
            { criterion: "weekly-report", version: 1, ref: "file:reports/weekly.md#weekly" },
            { criterion: "tests-green", version: 1, ref: "cmd: npm test -- weekly-report" },
          ],
          decidedAt: "2026-12-27T00:00:00.000Z",
          expiresAt: "2027-06-30T00:00:00Z",
        }),
        "--json",
      ]);
      if (!/^v-[0-9a-f]{12}$/.test(old.id ?? "")) fail(`旧裁决未返回合法 id：${old.id}`);
      if (old.record?.criterionVersions?.["weekly-report"] !== 1) fail("旧裁决缺判据版本快照");
      if (!Array.isArray(old.record?.evidence) || old.record.evidence.length !== 2) fail("旧裁决缺证据");
      const obsFile = path.join(dir, "observations.json");
      writeFileSync(
        obsFile,
        JSON.stringify({
          "weekly-report": { state: "pass", evidence: ["file:reports/weekly.md#weekly"] },
          "tests-green": { state: "pass", evidence: [{ ref: "cmd: npm test -- weekly-report", exitCode: 0 }] },
        }),
        "utf8",
      );
      const receipt = path.join(dir, "rerun-evidence.json");
      const first = runRerun([
        "rerun",
        "--ledger",
        ledger,
        "--verdict",
        old.id,
        "--verdict-by",
        "arbiter-bob",
        "--observations",
        obsFile,
        "--receipt",
        receipt,
        "--now",
        "2026-12-28T01:00:00.000Z",
        "--json",
      ]);
      if (first.status !== 0 || first.json?.ok !== true) fail(`复跑应成功：${first.stderr || first.stdout}`);
      const out1 = first.json;
      if (out1.added !== true || !/^v-[0-9a-f]{12}$/.test(out1.id ?? "") || out1.id === old.id) {
        fail(`复跑应产生新裁决入账：id=${out1.id} added=${out1.added}`);
      }
      if (out1.state !== "pass") fail(`复跑结论应为 pass：${out1.state}`);
      if (out1.criterionVersions?.["weekly-report"] !== 1 || out1.criterionVersions?.["tests-green"] !== 1) {
        fail(`复跑应用旧判据版本：${JSON.stringify(out1.criterionVersions)}`);
      }
      if (out1.record?.rerunOf !== old.id) fail(`新裁决未关联旧裁决：${JSON.stringify(out1.record)}`);
      if (out1.record?.criterionVersions?.["weekly-report"] !== 1) fail("新裁决未钉旧判据版本");
      const receiptDoc = existsSync(receipt) ? JSON.parse(readFileSync(receipt, "utf8")) : null;
      if (!receiptDoc || receiptDoc.schema !== "verdict-rerun-evidence/v1") fail("复跑证据包未写出或 schema 不符");
      if (receiptDoc.verdictId !== old.id) fail("复跑证据包未钉旧裁决 id");
      if (
        !Array.isArray(receiptDoc.criteria) ||
        !receiptDoc.criteria.some(
          (c) => c.criterion === "weekly-report" && c.version === 1 && c.statement === "周报已落盘并可读",
        )
      ) {
        fail(`复跑证据包缺冻结判据定义：${JSON.stringify(receiptDoc.criteria)}`);
      }
      if (!receiptDoc.observations || !receiptDoc.observations["weekly-report"]) {
        fail("复跑证据包未带观测数据（第三方无法独立执行）");
      }
      const repro = out1.rerunEvidence?.reproduce;
      if (!Array.isArray(repro?.args) || !repro.args.includes("--from-receipt")) {
        fail("复跑证据缺可执行 reproduce 命令");
      }
      const read1 = runLedger(["read", "--ledger", ledger, "--json"]);
      if (read1.counts?.verdicts !== 2) fail(`复跑后账本应有 2 条裁决：${JSON.stringify(read1.counts)}`);
      const oldView = read1.verdicts.find((v) => v.id === old.id);
      const newView = read1.verdicts.find((v) => v.id === out1.id);
      if (!oldView?.reruns?.includes(out1.id)) fail(`旧裁决读面未列出复跑新裁决：${JSON.stringify(oldView)}`);
      if (newView?.rerunOf !== old.id) fail(`新裁决读面未指回旧裁决：${JSON.stringify(newView)}`);

      // 第三方可独立执行：删掉原观测文件，仅凭账本 + 证据包按 reproduce.args 复跑
      rmSync(obsFile);
      const again = spawnSync(process.execPath, [RERUN_CLI, ...repro.args], {
        cwd: ROOT,
        encoding: "utf8",
        timeout: 60_000,
      });
      if (again.status !== 0) fail(`第三方按证据包独立复跑失败：${again.stderr || again.stdout}`);
      const againJson = JSON.parse(again.stdout);
      if (againJson.state !== "pass" || againJson.id !== out1.id || againJson.added !== false) {
        fail(`第三方独立复跑应同态幂等：state=${againJson.state} id=${againJson.id} added=${againJson.added}`);
      }
      // 第三方换自己的身份复跑：产出独立裁决入账，仍关联同一旧裁决
      const thirdArgs = repro.args.map((a) => (a === "arbiter-bob" ? "arbiter-carol" : a));
      const third = spawnSync(process.execPath, [RERUN_CLI, ...thirdArgs], {
        cwd: ROOT,
        encoding: "utf8",
        timeout: 60_000,
      });
      if (third.status !== 0) fail(`第三方换身份复跑失败：${third.stderr || third.stdout}`);
      const thirdJson = JSON.parse(third.stdout);
      if (
        thirdJson.added !== true ||
        thirdJson.id === out1.id ||
        thirdJson.record?.verdictBy !== "arbiter-carol" ||
        thirdJson.record?.rerunOf !== old.id
      ) {
        fail(
          `第三方换身份复跑未独立入账关联：${JSON.stringify({ id: thirdJson.id, added: thirdJson.added, record: thirdJson.record })}`,
        );
      }
      const read2 = runLedger(["read", "--ledger", ledger, "--json"]);
      if (read2.counts?.verdicts !== 3) fail(`第三方复跑后账本应有 3 条裁决：${read2.counts?.verdicts}`);
      if (!read2.verdicts.find((v) => v.id === old.id)?.reruns?.includes(thirdJson.id)) {
        fail("旧裁决未关联第三方复跑裁决");
      }
      return "按旧裁决钉住判据版本复跑→新裁决入账（rerunOf→旧、旧.reruns→新）；证据包自包含（冻结判据全文+观测），删原观测后第三方按 reproduce 独立执行同态并换身份入账";
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  "us-h-arbiter-rerun-verdict.acc-h-arbiter-2": () => {
    const dir = mkdtempSync(path.join(tmpdir(), "career-arbiter-rerun-2-"));
    try {
      const ledger = path.join(dir, "ledger.json");
      const cm = runLedger([
        "register-commitment",
        "--ledger",
        ledger,
        "--data",
        JSON.stringify({
          deliver: ["一份周报草稿"],
          refuse: ["不写生产"],
          criteria: [{ criterion: "weekly-report", version: 1, kind: "report-landed", statement: "周报已落盘并可读" }],
          deadline: "2027-06-30T00:00:00Z",
          atRisk: 50,
        }),
        "--json",
      ]);
      const old = runLedger([
        "register-verdict",
        "--ledger",
        ledger,
        "--data",
        JSON.stringify({
          commitmentId: cm.id,
          state: "pass",
          verdictBy: "arbiter-alice",
          criterionVersions: { "weekly-report": 1 },
          evidence: [{ criterion: "weekly-report", version: 1, ref: "file:reports/weekly.md" }],
          decidedAt: "2026-12-27T00:00:00.000Z",
          expiresAt: "2027-06-30T00:00:00Z",
        }),
        "--json",
      ]);
      const check0 = runRerun(["check", "--ledger", ledger, "--verdict", old.id, "--json"]);
      if (check0.status !== 0 || check0.json?.consistent !== true) {
        fail(`未改判据时核对应一致：${check0.stdout || check0.stderr}`);
      }
      // 判据在派发后被改动（违规）：weekly-report 升版 v1 → v2
      const bump = runLedger([
        "register-criterion",
        "--ledger",
        ledger,
        "--data",
        JSON.stringify({
          commitmentId: cm.id,
          criterion: "weekly-report",
          version: 2,
          kind: "report-landed",
          statement: "周报落盘且通过新规评审",
        }),
        "--json",
      ]);
      if (bump.added !== true || bump.record?.version !== 2) fail("判据升版 v2 未入账");
      const ledgerAfterBump = readFileSync(ledger, "utf8");

      const check1 = runRerun(["check", "--ledger", ledger, "--verdict", old.id, "--json"]);
      if (check1.status !== 1) fail(`判据被改动后核对应 exit 1：status=${check1.status}`);
      const bad = check1.json;
      if (bad?.consistent !== false || bad?.refused !== true || bad?.code !== "CRITERIA_VERSION_MISMATCH") {
        fail(`核对未指出判据版本不一致：${JSON.stringify(bad)}`);
      }
      if (!/判据版本不一致/.test(bad.message ?? "") || !/拒绝以新判据裁决老承诺/.test(bad.message ?? "")) {
        fail(`核对文案未指出不一致/拒绝新判据：${bad.message}`);
      }
      const mm = bad.mismatches?.find((m) => m.criterion === "weekly-report");
      if (mm?.frozen !== 1 || mm?.current !== 2) {
        fail(`不一致明细缺 weekly-report 1→2：${JSON.stringify(bad.mismatches)}`);
      }

      const obsFile = path.join(dir, "obs-v1.json");
      writeFileSync(
        obsFile,
        JSON.stringify({ "weekly-report": { state: "pass", evidence: ["file:reports/weekly.md"] } }),
        "utf8",
      );
      // 拒绝以新判据裁决老承诺（--criteria current）：exit 1，账本不变
      const currentRes = runRerun([
        "rerun",
        "--ledger",
        ledger,
        "--verdict",
        old.id,
        "--verdict-by",
        "arbiter-bob",
        "--criteria",
        "current",
        "--observations",
        obsFile,
        "--now",
        "2026-12-28T01:00:00.000Z",
        "--json",
      ]);
      if (currentRes.status !== 1) fail(`以新判据裁决老承诺应 exit 1：status=${currentRes.status}`);
      let errJson = null;
      try {
        errJson = JSON.parse(currentRes.stderr);
      } catch {
        /* ignore */
      }
      if (errJson?.error?.code !== "CRITERIA_VERSION_MISMATCH") {
        fail(`应报 CRITERIA_VERSION_MISMATCH：${currentRes.stderr}`);
      }
      if (!/拒绝以新判据裁决老承诺/.test(errJson?.error?.message ?? "")) {
        fail(`拒绝文案缺拒绝新判据：${errJson?.error?.message}`);
      }
      if (readFileSync(ledger, "utf8") !== ledgerAfterBump) fail("拒绝以新判据裁决时不得改写账本");
      if (runLedger(["read", "--ledger", ledger, "--json"]).counts?.verdicts !== 1) {
        fail("拒绝时不得入账新裁决");
      }

      // 按冻结 v1 仍可复跑：新裁决钉 v1 不钉 v2，报告如实指出当前版本不一致
      const frozenRes = runRerun([
        "rerun",
        "--ledger",
        ledger,
        "--verdict",
        old.id,
        "--verdict-by",
        "arbiter-bob",
        "--observations",
        obsFile,
        "--now",
        "2026-12-28T02:00:00.000Z",
        "--json",
      ]);
      if (frozenRes.status !== 0 || frozenRes.json?.state !== "pass") {
        fail(`按冻结 v1 复跑应成立：${frozenRes.stderr || frozenRes.stdout}`);
      }
      const f = frozenRes.json;
      if (f.criteriaSource !== "frozen" || f.criterionVersions?.["weekly-report"] !== 1) {
        fail(`冻结复跑未用 v1：${JSON.stringify(f.criterionVersions)}`);
      }
      if (f.criteriaCheck?.consistent !== false || f.criteriaCheck?.code !== "CRITERIA_VERSION_MISMATCH") {
        fail("冻结复跑报告未指出当前判据版本不一致");
      }
      if (f.record?.criterionVersions?.["weekly-report"] !== 1 || f.record?.rerunOf !== old.id) {
        fail("新裁决未钉历史 v1 并关联旧裁决");
      }
      const view = runLedger(["read", "--ledger", ledger, "--json"]);
      if (view.counts?.verdicts !== 2) fail(`冻结复跑后账本应有 2 条裁决：${view.counts?.verdicts}`);
      if (view.commitments?.[0]?.criteriaVersion?.["weekly-report"] !== 2) {
        fail("承诺当前判据版本应为 v2（被违规改动事实保留）");
      }
      return "判据派发后改动（v1→v2）：check 退 1 指出判据版本不一致（weekly-report 1→2）并拒绝以新判据裁决老承诺；--criteria current 退 1 CRITERIA_VERSION_MISMATCH 且账本不变；按冻结 v1 复跑仍成立并把 v1 钉进新裁决";
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
};
const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
console.log(`pass ${story}.${scenario}: ${check()}`);
