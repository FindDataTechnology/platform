#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// us-wp-panel-caliber-visible A1/A2 场景判据（change: wire-platform-panel-caliber-evidence）。
// 真跑兄弟仓 fd-wire 的看板实现（不触网、不猜）：
//   后端：pytest TestPerPanelAsOf + wire-panel-caliber-probe.py（真实 refresh_spec_with_contracts + 内存 sqlite）
//   前端：vitest DashboardRenderer.test.tsx -t "逐面板陈旧标记"（真实 React 渲染）
// 再核对 DashboardPane→DashboardRenderer 的 panelStatus 接线与徽章落位。
// 兄弟仓或运行依赖缺失 → fail（退出 1），不放绿。
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const STORY = "us-wp-panel-caliber-visible";
const arg = (n) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : null;
};
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) {
  console.log("usage: --story <id> --scenario <A1|A2>（acceptance 探针，无参即空跑）");
  process.exit(0);
}
const fail = (m) => {
  console.error(`FAIL ${story}.${scenario}: ${m}`);
  process.exit(1);
};
const assert = (cond, msg) => {
  if (!cond) fail(msg);
};
const ANSI_ESCAPE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");
const stripAnsi = (s) => String(s ?? "").replace(ANSI_ESCAPE, "");
const tail = (s, n = 700) => stripAnsi(s).trim().slice(-n);

if (story !== STORY || !["A1", "A2"].includes(scenario)) {
  fail(`unknown story/scenario pair（支持 ${STORY}.A1 / .A2）`);
}

function wireRepo() {
  const reposRoot = process.env.FD_REPOS_ROOT || path.join(os.homedir(), "finddata");
  const candidates = [
    process.env.FD_WIRE_ROOT,
    path.join(reposRoot, "fd-wire"),
    path.join(ROOT, "..", "fd-wire"),
    path.join(ROOT, "..", "..", "fd-wire"),
  ].filter(Boolean);
  for (const c of candidates) {
    if (
      existsSync(path.join(c, "api", "fd_wire_api", "artifacts", "query_contract.py")) &&
      existsSync(path.join(c, "web", "src", "console", "dashboard", "DashboardRenderer.tsx"))
    ) {
      return path.resolve(c);
    }
  }
  fail(`未找到兄弟仓 fd-wire（可设 FD_WIRE_ROOT；尝试过：${candidates.join(", ")}）`);
}

function run(cmd, args, { cwd, env, timeout = 180_000 } = {}) {
  return spawnSync(cmd, args, {
    cwd,
    encoding: "utf8",
    timeout,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1", ...(env ?? {}) },
  });
}

function pickPython(repo) {
  const candidates = [
    process.env.FD_WIRE_PYTHON,
    path.join(repo, "api", ".venv", "bin", "python"),
    path.join(repo, "api", ".venv", "bin", "python3"),
    "python3",
  ].filter(Boolean);
  const tried = [];
  for (const py of candidates) {
    if (py.includes(path.sep) && !existsSync(py)) continue;
    const probe = run(py, ["-c", "import sqlalchemy, pytest, fastapi; print('ok')"], {
      cwd: repo,
      timeout: 30_000,
    });
    if (probe.status === 0) return py;
    tried.push(`${py}: ${tail(`${probe.stderr ?? ""}${probe.stdout ?? ""}${probe.error?.message ?? ""}`, 120)}`);
  }
  fail(`找不到能跑 fd-wire 后端测试的 Python（可设 FD_WIRE_PYTHON；${tried.join(" | ") || "无候选"}）`);
}

function readWire(repo, rel) {
  try {
    return readFileSync(path.join(repo, rel), "utf8");
  } catch {
    fail(`fd-wire 缺文件 ${rel}——判不出`);
  }
}

function runBackend(repo) {
  const apiDir = path.join(repo, "api");
  const python = pickPython(repo);

  // 1) fd-wire 自己的 TestPerPanelAsOf 三例（真实 pytest + 内存 sqlite）
  const pt = run(
    python,
    ["-m", "pytest", "tests/test_query_contract.py", "-k", "TestPerPanelAsOf", "-q", "-p", "no:cacheprovider"],
    { cwd: apiDir, timeout: 180_000 },
  );
  const ptOut = `${pt.stdout ?? ""}\n${pt.stderr ?? ""}`;
  if (pt.error) fail(`无法运行 fd-wire pytest：${pt.error.message}`);
  if (pt.status !== 0) fail(`fd-wire pytest TestPerPanelAsOf 未全绿（exit ${pt.status}）：${tail(ptOut)}`);
  if (!/\b3 passed\b/.test(stripAnsi(ptOut))) {
    fail(`fd-wire pytest TestPerPanelAsOf 期望 3 passed，实际：${tail(ptOut)}`);
  }

  // 2) 本 change 的具名后端场景探针（真实 refresh_spec_with_contracts）
  const probe = path.join(ROOT, "scripts", "wire-panel-caliber-probe.py");
  const pr = run(python, ["-B", probe, repo, scenario], {
    cwd: apiDir,
    timeout: 60_000,
    env: { PYTHONPATH: apiDir },
  });
  const prOut = `${pr.stdout ?? ""}\n${pr.stderr ?? ""}`;
  if (pr.error) fail(`无法运行后端场景探针：${pr.error.message}`);
  if (pr.status !== 0) fail(`后端场景探针失败（exit ${pr.status}）：${tail(prOut)}`);
  const lines = stripAnsi(pr.stdout).trim().split("\n").filter(Boolean);
  let parsed;
  try {
    parsed = JSON.parse(lines[lines.length - 1]);
  } catch {
    fail(`后端场景探针输出非 JSON：${tail(prOut)}`);
  }
  assert(parsed?.ok === true, `后端场景探针未报 ok：${JSON.stringify(parsed)}`);
  assert(parsed.scenario === scenario, `后端场景探针 scenario 不符：${parsed.scenario}`);
  return parsed.detail;
}

function runFrontend(repo) {
  const webDir = path.join(repo, "web");
  const vitest = path.join(webDir, "node_modules", ".bin", "vitest");
  if (!existsSync(vitest)) fail(`fd-wire 前端依赖缺失（${vitest} 不存在）——判不出`);
  const vt = run(
    vitest,
    ["run", "src/console/dashboard/DashboardRenderer.test.tsx", "-t", "逐面板陈旧标记"],
    { cwd: webDir, timeout: 240_000, env: { CI: "1" } },
  );
  const out = stripAnsi(`${vt.stdout ?? ""}\n${vt.stderr ?? ""}`);
  if (vt.error) fail(`无法运行 fd-wire vitest：${vt.error.message}`);
  if (vt.status !== 0) fail(`fd-wire 前端陈旧徽章测试未全绿（exit ${vt.status}）：${tail(out)}`);
  if (!/Test Files\s+1 passed/.test(out) || !/Tests\s+3 passed/.test(out)) {
    fail(`fd-wire DashboardRenderer 陈旧标记测试期望 3 passed，实际：${tail(out)}`);
  }
  return "vitest DashboardRenderer 陈旧徽章 3/3 passed";
}

function assertA1Wiring(repo) {
  const pane = readWire(repo, "web/src/console/dashboard/DashboardPane.tsx");
  const renderer = readWire(repo, "web/src/console/dashboard/DashboardRenderer.tsx");
  const zh = readWire(repo, "web/src/i18n/zh.ts");
  const en = readWire(repo, "web/src/i18n/en.ts");

  assert(/status === "kept"/.test(pane), "DashboardPane 未把 kept 状态映射进 panelStatus");
  assert(/asOf:\s*p\.as_of \?\? null/.test(pane), "DashboardPane 未把逐面板 as_of 透传（缺则 null 不猜）");
  assert(/<DashboardRenderer[^>]*\bpanelStatus=\{panelStatus\}/.test(pane), "DashboardPane 未把 panelStatus 交给 DashboardRenderer");

  assert(/\{stale\?\.kept && \(/.test(renderer), "DashboardRenderer 陈旧徽章未受 stale.kept 门控");
  assert(/data-testid="dashboard-panel-stale"/.test(renderer), "DashboardRenderer 缺少 dashboard-panel-stale 徽章");
  assert(/formatAsOf\(stale\.asOf\)/.test(renderer), "陈旧徽章未用 formatAsOf(stale.asOf) 显示真实取数时刻");
  assert(/staleBadgeUnknown/.test(renderer), "无取数时刻未走 staleBadgeUnknown 文案");
  assert(/data-panel-id=\{panel\.id\}/.test(renderer), "面板未以 data-panel-id 包裹（面板 DOM/截图边界）");
  assert(/<PanelCard[^>]*\bstale=\{panelStatus\?\.\[panel\.id\]\}/.test(renderer), "panelStatus 未按面板 id 传入各面板卡");

  assert(/staleBadgeUnknown:\s*"陈旧 · 取数时间未知"/.test(zh), "中文文案缺「陈旧 · 取数时间未知」");
  assert(/staleBadge:\s*"陈旧 · 数据截至 \{\{time\}\}"/.test(zh), "中文文案缺「陈旧 · 数据截至 {{time}}」");
  assert(/staleBadgeUnknown:\s*"Stale · fetch time unknown"/.test(en), "英文文案缺「Stale · fetch time unknown」");
}

function assertA2Wiring(repo) {
  const pane = readWire(repo, "web/src/console/dashboard/DashboardPane.tsx");
  const renderer = readWire(repo, "web/src/console/dashboard/DashboardRenderer.tsx");

  // panelStatus 由「当前」刷新响应重新派生，不累积上一轮状态。
  assert(/const panelStatus = contractPanels/.test(pane), "panelStatus 不是由当前刷新响应构造（残留上一轮风险）");
  assert(/\.filter\(\(p\) => p\.status === "kept" \|\| p\.status === "refreshed"\)/.test(pane), "panelStatus 未覆盖 kept/refreshed 两种刷新结果");
  assert(/kept:\s*p\.status === "kept"/.test(pane), "refreshed 面板可能被误标为 kept");
  // rendered 面板：仅 stale.kept 时显示徽章；refreshed（kept:false）不显示旧时刻。
  assert(/\{stale\?\.kept && \(/.test(renderer), "陈旧徽章未以 stale.kept 为门（refreshed 可能残留旧标）");
}

const repo = wireRepo();
const backendDetail = runBackend(repo);
const frontendDetail = runFrontend(repo);
if (scenario === "A1") assertA1Wiring(repo);
if (scenario === "A2") assertA2Wiring(repo);
console.log(
  `pass ${story}.${scenario}: 后端「${backendDetail}」；前端 ${frontendDetail}；接线/文案核对通过（${repo}）`,
);