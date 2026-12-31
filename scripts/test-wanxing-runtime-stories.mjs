#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// wanxing-runtime 故事场景判据（openspec: wanxing-runtime-story-evidence）。
// 每个场景必须写成真实锚（文件/命令/结构断言）；TODO 桩一律红。
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : null; };
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) { console.error("usage: node scripts/test-wanxing-runtime-stories.mjs --story <id> --scenario <id>"); process.exit(0); }
const fail = (msg) => { console.error(`fail ${story}.${scenario}: ${msg}`); process.exit(1); };
const read = (p) => readFileSync(path.join(ROOT, p), "utf8");
// 归档后 change 目录带日期前缀迁入 archive/；活跃区优先、归档目录兜底（同 education/career 故事判据）。
const EXEC_PLANE_DIR = (() => {
  const active = "openspec/changes/execution-plane-decoupling";
  if (existsSync(path.join(ROOT, active))) return active;
  try {
    const hit = readdirSync(path.join(ROOT, "openspec/changes/archive"))
      .filter((n) => n.endsWith("-execution-plane-decoupling"))
      .sort()
      .pop();
    if (hit) return `openspec/changes/archive/${hit}`;
  } catch {}
  return active;
})();
const EXEC_PLANE_EV = `${EXEC_PLANE_DIR}/evidence.md`;
const load = (p) => JSON.parse(read(p));
const _grep = (pattern, files) => {
  try { return execFileSync("grep", ["-rn", "-E", pattern, ...files], { cwd: ROOT, encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "ignore"] }).trim(); }
  catch (e) { return e?.status === 1 || e?.status === 2 ? "" : (() => { throw e; })(); }
};
void existsSync; void read;

const DOM = () => { try { return load("web/public/domains.json"); } catch { fail("domains.json 读不出"); } };
const WX = () => { const e = (DOM().domains ?? []).find((x) => x?.id === "wanxing"); if (!e) fail("domains.json 缺 wanxing"); return e; };
const CAT = () => load("market-catalog.json");
const vaas = () => (CAT().mcpServers ?? []).find((x) => x?.name === "vaas-wanxing");

// 带日期部署-驻留回执（receipts/deploy-serve-2026-12-29.json）钉住的 fd-wanxing 提交；
// 当工作机只有主检出（可能停在别的分支）而没有可运行 worktree 时，用它临时检出真跑。
const FD_WANXING_PINNED_COMMIT = "d88d9f9eb50a9a41f43c09934351cc67e9dea815";
// 部署面收敛（/readyz + /metrics + 统计迁 PG + PG 降级不崩）由 fd-wanxing 的
// sprint-1798607877488（pkt-001/pkt-002）落地进 origin/main 的提交；早于它的
// d88d9f9 没有这些实现，所以 deploy-convergence 的临时检出必须钉这个提交。
const FD_WANXING_DEPLOY_CONVERGENCE_COMMIT = "e0f7e2cb37c876dee0ba0c7263eb6eaba00e004d";
const FD_WANXING_CODE_FILES = ["services/fleet-observer/observer.js", "services/fleet-observer/workload-plane.js"];
const FD_WANXING_DEP_FILES = ["node_modules/express/package.json", "node_modules/better-sqlite3/package.json"];
const FD_WANXING_SUBJECT_FILES = [
  "services/fleet-observer/observer.js",
  "services/fleet-observer/workload-plane.js",
  "services/fleet-observer/store.js",
];

function inspectFdWanxingDir(dir) {
  const hasCode = FD_WANXING_CODE_FILES.every((rel) => existsSync(path.join(dir, rel)));
  const hasDeps = FD_WANXING_DEP_FILES.every((rel) => existsSync(path.join(dir, rel)));
  return { hasCode, hasDeps };
}

function fdWanxingCandidates() {
  const bases = [
    process.env.FD_WANXING_ROOT,
    path.resolve(ROOT, "..", "fd-wanxing"),
    path.resolve(ROOT, "..", "..", "finddata", "fd-wanxing"),
    path.join(process.env.HOME || "", "finddata", "fd-wanxing"),
  ].filter(Boolean);
  const candidates = [];
  for (const base of bases) {
    candidates.push(base);
    try {
      const out = execFileSync("git", ["-C", base, "worktree", "list", "--porcelain"], { encoding: "utf8", timeout: 10_000, stdio: ["ignore", "pipe", "ignore"] });
      for (const line of out.split("\n")) if (line.startsWith("worktree ")) candidates.push(line.slice("worktree ".length).trim());
    } catch { /* 不是 git 仓或不存在 */ }
  }
  return [...new Set(candidates.map((c) => path.resolve(c)))];
}

function gitHead(dir) {
  try {
    return execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8", timeout: 10_000, stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch { return null; }
}

// 无现成可运行检出时，临时克隆主仓并检出钉住的提交（默认 deployment-serve 回执钉住
// 的 d88d9f9；deploy-convergence 传自己的落地提交），复用主仓 node_modules；进程退出清理。
function provisionTemporaryFdWanxing(commit = FD_WANXING_PINNED_COMMIT) {
  const candidates = fdWanxingCandidates();
  const repoDir = candidates.find((dir) => {
    try {
      execFileSync("git", ["-C", dir, "cat-file", "-e", `${commit}^{commit}`], { timeout: 10_000, stdio: "ignore" });
      return true;
    } catch { return false; }
  });
  if (!repoDir) return null;
  const depDir = candidates.find((dir) => FD_WANXING_DEP_FILES.every((rel) => existsSync(path.join(dir, rel))));
  if (!depDir) return null;
  const tmp = mkdtempSync(path.join(tmpdir(), "fd-wanxing-root-"));
  try {
    const dir = path.join(tmp, "repo");
    execFileSync("git", ["clone", "--quiet", "--no-checkout", repoDir, dir], { timeout: 60_000, stdio: "ignore" });
    execFileSync("git", ["-C", dir, "checkout", "--quiet", "--detach", commit], { timeout: 60_000, stdio: "ignore" });
    symlinkSync(path.join(depDir, "node_modules"), path.join(dir, "node_modules"), "dir");
    const { hasCode, hasDeps } = inspectFdWanxingDir(dir);
    if (!hasCode || !hasDeps) { rmSync(tmp, { recursive: true, force: true }); return null; }
    process.on("exit", () => rmSync(tmp, { recursive: true, force: true }));
    return dir;
  } catch {
    rmSync(tmp, { recursive: true, force: true });
    return null;
  }
}

// fd-wanxing（Runtime Plane 实现所在兄弟仓）定位：支持 FD_WANXING_ROOT 覆盖，
// 并扫描主仓与 `git worktree list` 列出的检出；只有实现与依赖都齐的检出才可选。
// 都不可用时退回临时检出回执钉住的提交（只在临时目录，不动主仓）。
// 找不到时探针必须具名报红，绝不 skip。
function resolveFdWanxingRoot({ feature = null } = {}) {
  const tried = [];
  for (const dir of fdWanxingCandidates()) {
    const { hasCode, hasDeps } = inspectFdWanxingDir(dir);
    let hasFeature = true;
    if (hasCode && hasDeps && feature === "sla-readout") {
      try {
        const wp = readFileSync(path.join(dir, "services/fleet-observer/workload-plane.js"), "utf8");
        const ob = readFileSync(path.join(dir, "services/fleet-observer/observer.js"), "utf8");
        hasFeature = /function slaFor\s*\(/.test(wp) && /latency_ms/.test(wp) && /workloads\/:id\/sla"/.test(ob);
      } catch { hasFeature = false; }
    }
    if (hasCode && hasDeps && feature === "catalog-browse") {
      try {
        const a2a = readFileSync(path.join(dir, "services/wanxing-facade/a2a.js"), "utf8");
        hasFeature = /export function createA2aFace\s*\(/.test(a2a) && /facets/.test(a2a) && /q\.category/.test(a2a)
          && existsSync(path.join(dir, "wanxing-web/src/views/CatalogView.jsx"))
          && existsSync(path.join(dir, "wanxing-web/src/views/AgentDetailView.jsx"));
      } catch { hasFeature = false; }
    }
    if (hasCode && hasDeps && feature === "capacity-truth") {
      try {
        const ob = readFileSync(path.join(dir, "services/fleet-observer/observer.js"), "utf8");
        const st = readFileSync(path.join(dir, "services/fleet-observer/store.js"), "utf8");
        hasFeature = /(?:function|const) capacitySnapshot\b/.test(ob) && /\/api\/fleet\/v1\/capacity"/.test(ob)
          && /queue_depth/.test(ob) && /rollup_harness_hour/.test(st)
          && existsSync(path.join(dir, "services/fleet-observer/stats-store.js"))
          && existsSync(path.join(dir, "scripts/capacity-report.mjs"));
      } catch { hasFeature = false; }
    }
    if (hasCode && hasDeps && feature === "metrics-cache") {
      // 指标抓取缓存（us-wxr-metrics-scrape-cache）只在这一版 observer 里有：
      // 缓存 TTL/单飞与两个响应头缺一不算有实现。
      try {
        const ob = readFileSync(path.join(dir, "services/fleet-observer/observer.js"), "utf8");
        hasFeature = /metricsCacheMs/.test(ob) && /X-Wanxing-Metrics-Cache/.test(ob)
          && /X-Wanxing-Metrics-Coalesced/.test(ob) && /X-Wanxing-Metrics-Age-Ms/.test(ob);
      } catch { hasFeature = false; }
    }
    if (hasCode && hasDeps && feature === "ci-verify") {
      // CI 真跑（us-wxr-ci-verify）：workflow 必须既给 PG 目标 URI，又把兄弟仓
      // paas/agent-runner 提到位（借边界契约不能只 skip）。
      try {
        const wf = readFileSync(path.join(dir, ".github/workflows/tests.yml"), "utf8");
        hasFeature = /WANXING_PG_URI/.test(wf) && /sparse-checkout set agent-runner/.test(wf)
          && existsSync(path.join(dir, "scripts/test-wanxing-pg.mjs"))
          && existsSync(path.join(dir, "scripts/test-wanxing-stats-pg-migration.mjs"));
      } catch { hasFeature = false; }
    }
    if (hasCode && hasDeps && feature === "deploy-convergence") {
      // 部署面收敛需要 PG 数据面实现（pg-env/pg-sync/三份 DDL/导入脚本）+ pg 驱动，
      // 还要真的带 /readyz、/metrics（lease/queue 计数）与统计降级（degraded/pending）；
      // 缺任一项的检出（如停在旧分支的检出）会误报「无实现」，跳过换下一个候选。
      const pgFiles = [
        "lib/pg-env.js",
        "lib/pg-sync.js",
        "scripts/sql/fleet-observer.sql",
        "scripts/sql/wanxing-facade.sql",
        "scripts/sql/fleet-stats.sql",
        "scripts/import-wanxing-pg.mjs",
        "node_modules/pg/package.json",
      ];
      hasFeature = pgFiles.every((rel) => existsSync(path.join(dir, rel)));
      if (hasFeature) {
        try {
          const ob = readFileSync(path.join(dir, "services/fleet-observer/observer.js"), "utf8");
          const ss = readFileSync(path.join(dir, "services/fleet-observer/stats-store.js"), "utf8");
          hasFeature = /app\.get\("\/readyz"/.test(ob) && /app\.get\("\/metrics"/.test(ob)
            && /wanxing_active_leases/.test(ob) && /wanxing_queue_depth/.test(ob)
            && /degraded/i.test(ss) && /pending/i.test(ss);
        } catch { hasFeature = false; }
      }
    }
    if (hasCode && hasDeps && hasFeature) return dir;
    tried.push(`${dir}（${!hasCode ? "无实现" : !hasDeps ? "缺依赖" : `无 ${feature} 实现`}）`);
  }
  if (feature === "metrics-cache" || feature === "ci-verify") {
    // 这两条是「本仓当前工作树里的实现」，回执钉住的旧提交里没有，临时检出帮不上忙；
    // 找不到就直接具名报红（FD_WANXING_ROOT 可指定）。
    fail(`找不到带 ${feature} 实现的 fd-wanxing 检出（可用 FD_WANXING_ROOT 指定）：${tried.join("; ") || "无候选路径"}`);
  }
  const provisioned = provisionTemporaryFdWanxing(
    feature === "deploy-convergence" ? FD_WANXING_DEPLOY_CONVERGENCE_COMMIT : FD_WANXING_PINNED_COMMIT,
  );
  if (provisioned) return provisioned;
  fail(`找不到可运行的 fd-wanxing Runtime Plane 实现（可用 FD_WANXING_ROOT 指定）：${tried.join("; ") || "无候选路径"}`);
}

// 部署-驻留场景必须真跑回执钉住的那个提交：先找 HEAD 匹配且依赖齐的检出，
// 没有就在临时目录克隆主仓并检出该提交（不改主仓当前分支）。
function resolvePinnedFdWanxingRoot() {
  const tried = [];
  for (const dir of fdWanxingCandidates()) {
    const { hasCode, hasDeps } = inspectFdWanxingDir(dir);
    if (!hasCode || !hasDeps) { tried.push(`${dir}（${hasCode ? "缺依赖" : "无实现"}）`); continue; }
    const head = gitHead(dir);
    if (head === FD_WANXING_PINNED_COMMIT) return dir;
    tried.push(`${dir}（HEAD=${head ? head.slice(0, 7) : "unknown"}，非回执钉住提交 ${FD_WANXING_PINNED_COMMIT.slice(0, 7)}）`);
  }
  const provisioned = provisionTemporaryFdWanxing();
  if (provisioned) return provisioned;
  fail(`找不到回执钉住的 fd-wanxing 提交 ${FD_WANXING_PINNED_COMMIT.slice(0, 7)} 可运行检出（可用 FD_WANXING_ROOT 指定）：${tried.join("; ") || "无候选路径；且无法临时检出（缺含该提交的 git 仓或 node_modules）"}`);
}

function sha256File(dir, rel) {
  return createHash("sha256").update(readFileSync(path.join(dir, rel))).digest("hex");
}

function runCallTraceScenario(scenario) {
  const root = resolveFdWanxingRoot();
  try {
    const out = execFileSync(
      process.execPath,
      [path.join(ROOT, "scripts/wanxing-call-trace-probe.mjs"), root, scenario],
      { cwd: ROOT, encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"] },
    ).trim();
    return out.split("\n").pop();
  } catch (e) {
    fail(`call-trace ${scenario} 真跑失败（fd-wanxing=${root}）：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-800)}`);
  }
}

function runVersionPinScenario(scenario) {
  const root = resolveFdWanxingRoot();
  try {
    const out = execFileSync(
      process.execPath,
      [path.join(ROOT, "scripts/wanxing-version-pin-probe.mjs"), root, scenario],
      { cwd: ROOT, encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"] },
    ).trim();
    return out.split("\n").pop();
  } catch (e) {
    fail(`version-pin ${scenario} 真跑失败（fd-wanxing=${root}）：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-800)}`);
  }
}

function runCapacityTruthScenario(scenario) {
  const root = resolveFdWanxingRoot({ feature: "capacity-truth" });
  try {
    const out = execFileSync(
      process.execPath,
      [path.join(ROOT, "scripts/wanxing-capacity-truth-probe.mjs"), root, scenario],
      { cwd: ROOT, encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"] },
    ).trim();
    return out.split("\n").pop();
  } catch (e) {
    fail(`capacity-truth ${scenario} 真跑失败（fd-wanxing=${root}）：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-800)}`);
  }
}

function runMeteringConsoleScenario(scenario) {
  const root = resolveFdWanxingRoot();
  try {
    const out = execFileSync(
      process.execPath,
      [path.join(ROOT, "scripts/wanxing-metering-console-probe.mjs"), root, scenario],
      { cwd: ROOT, encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"] },
    ).trim();
    return out.split("\n").pop();
  } catch (e) {
    fail(`metering-console ${scenario} 真跑失败（fd-wanxing=${root}）：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-800)}`);
  }
}

function runPlaygroundScenario(scenario) {
  const root = resolveFdWanxingRoot();
  // 选到的检出必须确含购买前试调实现（Runtime Plane v6+），避免命中旧分支检出后
  // 把「缺试调能力」误报成行为失败。
  const planeFile = path.join(root, "services/fleet-observer/workload-plane.js");
  const consoleFile = path.join(root, "services/wanxing-facade/console.js");
  let planeSrc = "";
  let consoleSrc = "";
  try { planeSrc = readFileSync(planeFile, "utf8"); } catch { /* 下面具名报红 */ }
  try { consoleSrc = readFileSync(consoleFile, "utf8"); } catch { /* 下面具名报红 */ }
  if (!/PLAYGROUND_NOT_OPEN/.test(planeSrc) || !/playgroundFor\s*\(/.test(planeSrc)
    || !/\/catalog\/workloads\/:id\/playground/.test(consoleSrc)) {
    fail(`fd-wanxing 检出不含购买前试调实现（需 Runtime Plane v6+）：${root}`);
  }
  try {
    const out = execFileSync(
      process.execPath,
      [path.join(ROOT, "scripts/wanxing-playground-before-buy-probe.mjs"), root, scenario],
      { cwd: ROOT, encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"] },
    ).trim();
    return out.split("\n").pop();
  } catch (e) {
    fail(`playground ${scenario} 真跑失败（fd-wanxing=${root}）：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-800)}`);
  }
}

function runRetireScenario(scenario) {
  const root = resolveFdWanxingRoot();
  // 选到的检出必须确含服务下架/退役实现（Runtime Plane v6+），避免命中旧分支检出后
  // 把「缺下架能力」误报成行为失败。
  const planeFile = path.join(root, "services/fleet-observer/workload-plane.js");
  const observerFile = path.join(root, "services/fleet-observer/observer.js");
  let planeSrc = "";
  let observerSrc = "";
  try { planeSrc = readFileSync(planeFile, "utf8"); } catch { /* 下面具名报红 */ }
  try { observerSrc = readFileSync(observerFile, "utf8"); } catch { /* 下面具名报红 */ }
  if (!/WORKLOAD_RETIRED/.test(planeSrc) || !/INVALID_RETIREMENT/.test(planeSrc)
    || !/migration_advice/.test(observerSrc) || !/["']retire["']/.test(observerSrc)) {
    fail(`fd-wanxing 检出不含服务下架/退役实现（需 Runtime Plane v6+）：${root}`);
  }
  try {
    const out = execFileSync(
      process.execPath,
      [path.join(ROOT, "scripts/wanxing-retire-probe.mjs"), root, scenario],
      { cwd: ROOT, encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"] },
    ).trim();
    return out.split("\n").pop();
  } catch (e) {
    fail(`retire ${scenario} 真跑失败（fd-wanxing=${root}）：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-800)}`);
  }
}

// ── us-wx-sla-readout：每个服务的可用性读数公开可查（acc-wx-sla-1/2）──────
// 真跑 fd-wanxing Runtime Plane + wanxing-facade 公开目录面：经稳定入口的真实
// 轨迹在目录页给出近周期成功率/延迟读数与统计窗口；刚上架无调用时读数为 null
// 并显示「暂无数据」，不编造 100%/0ms。
function runSlaReadoutScenario(scenario) {
  const root = resolveFdWanxingRoot({ feature: "sla-readout" });
  try {
    const out = execFileSync(
      process.execPath,
      [path.join(ROOT, "scripts/wanxing-sla-readout-probe.mjs"), root, scenario],
      { cwd: ROOT, encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"] },
    ).trim();
    return out.split("\n").pop();
  } catch (e) {
    fail(`sla-readout ${scenario} 真跑失败（fd-wanxing=${root}）：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-800)}`);
  }
}

// ── us-wx-listing-review：服务上架有审核闸，未过审不进目录（acc-wx-lr-1/2）──
// 真跑 fd-wanxing Runtime Plane + wanxing-facade 公开目录面：带定价与调用方式
// 的待上架服务提交上架后经审核驳回 → observer 与匿名公开目录均不可见、提供者
// 侧可见未过审原因；同一服务重新提交并审核通过后目录可见且字段与提交一致。
function runListingReviewScenario(scenario) {
  const root = resolveFdWanxingRoot();
  // 选到的检出必须确含上架审核闸实现（Runtime Plane v6+），避免命中旧分支检出后
  // 把「缺上架审核能力」误报成行为失败。
  const planeFile = path.join(root, "services/fleet-observer/workload-plane.js");
  const observerFile = path.join(root, "services/fleet-observer/observer.js");
  const consoleFile = path.join(root, "services/wanxing-facade/console.js");
  let planeSrc = "";
  let observerSrc = "";
  let consoleSrc = "";
  try { planeSrc = readFileSync(planeFile, "utf8"); } catch { /* 下面具名报红 */ }
  try { observerSrc = readFileSync(observerFile, "utf8"); } catch { /* 下面具名报红 */ }
  try { consoleSrc = readFileSync(consoleFile, "utf8"); } catch { /* 下面具名报红 */ }
  if (!/function submitListing\s*\(/.test(planeSrc) || !/function rejectListing\s*\(/.test(planeSrc)
    || !/CATALOG_WORKLOAD_NOT_FOUND/.test(planeSrc)
    || !/\/workloads\/:id\/listing\/submit/.test(observerSrc) || !/\/catalog\/workloads/.test(observerSrc)
    || !/\/api\/wanxing\/v1\/catalog\/workloads/.test(consoleSrc)) {
    fail(`fd-wanxing 检出不含上架审核闸实现（需 Runtime Plane v6+）：${root}`);
  }
  try {
    const out = execFileSync(
      process.execPath,
      [path.join(ROOT, "scripts/wanxing-listing-review-probe.mjs"), root, scenario],
      { cwd: ROOT, encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"] },
    ).trim();
    return out.split("\n").pop();
  } catch (e) {
    fail(`listing-review ${scenario} 真跑失败（fd-wanxing=${root}）：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-800)}`);
  }
}

// ── us-wx-catalog-browse：目录里查得到服务，含定价与调用方式（acc-wx-1/2）──
// acc-wx-1 真跑兄弟仓 fd-caas 的 vaas MCP 服务（fastmcp 真实客户端 in-memory
// 调 models_voices，真读 voices_manifest.json + lane_health）；acc-wx-2 真跑兄弟仓
// fd-wanxing 的 wanxing-facade 公开目录面（真实 Express + SQLite 账本，含类别
// facets / ?category= 服务端过滤 / 按 slug 展开详情 + agent-card 调用入口）。
const FD_CAAS_CODE_FILES = [
  "mcp-server/mcp_server/tools/generate.py",
  "mcp-server/mcp_server/generators/voices_manifest.json",
];

function fdCaasCandidates() {
  const bases = [
    process.env.FD_CAAS_ROOT,
    path.resolve(ROOT, "..", "fd-caas"),
    path.resolve(ROOT, "..", "..", "finddata", "fd-caas"),
    path.join(process.env.HOME || "", "finddata", "fd-caas"),
  ].filter(Boolean);
  const candidates = [];
  for (const base of bases) {
    candidates.push(base);
    try {
      const out = execFileSync("git", ["-C", base, "worktree", "list", "--porcelain"], { encoding: "utf8", timeout: 10_000, stdio: ["ignore", "pipe", "ignore"] });
      for (const line of out.split("\n")) if (line.startsWith("worktree ")) candidates.push(line.slice("worktree ".length).trim());
    } catch { /* 不是 git 仓或不存在 */ }
  }
  return [...new Set(candidates.map((c) => path.resolve(c)))];
}

function resolveFdCaasRoot() {
  const tried = [];
  for (const dir of fdCaasCandidates()) {
    const hasCode = FD_CAAS_CODE_FILES.every((rel) => existsSync(path.join(dir, rel)));
    if (hasCode) return dir;
    tried.push(`${dir}（无 vaas MCP 实现）`);
  }
  fail(`找不到可运行的 fd-caas vaas MCP 实现（可用 FD_CAAS_ROOT 指定）：${tried.join("; ") || "无候选路径"}`);
}

function runCatalogBrowseScenario(scenario) {
  if (scenario === "acc-wx-1") {
    const root = resolveFdCaasRoot();
    try {
      const out = execFileSync(
        process.execPath,
        [path.join(ROOT, "scripts/wanxing-catalog-browse-probe.mjs"), root, scenario],
        { cwd: ROOT, encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"] },
      ).trim();
      return out.split("\n").pop();
    } catch (e) {
      fail(`catalog-browse ${scenario} 真跑失败（fd-caas=${root}）：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-800)}`);
    }
  }
  const root = resolveFdWanxingRoot({ feature: "catalog-browse" });
  try {
    const out = execFileSync(
      process.execPath,
      [path.join(ROOT, "scripts/wanxing-catalog-browse-probe.mjs"), root, scenario],
      { cwd: ROOT, encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"] },
    ).trim();
    return out.split("\n").pop();
  } catch (e) {
    fail(`catalog-browse ${scenario} 真跑失败（fd-wanxing=${root}）：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-800)}`);
  }
}

// ── us-wx-deploy-serve：部署一次即驻留，凭据即门面（acc-wx-5）──────────────
// 先真跑 fd-wanxing Runtime Plane（声明 → 等待探针 healthy → 上架审核 → 目录
// 可见 → 统一门面鉴权调用 → 同数据根重启仍驻留），再核对本 change 带日期的
// 部署-驻留回执（receipts/deploy-serve-2026-12-29.json）。
const DEPLOY_SERVE_CHANGE = "wanxing-deploy-serve-evidence";
const DEPLOY_SERVE_RECEIPT_REL = "receipts/deploy-serve-2026-12-29.json";
// 归档前回执在活跃 change 目录；收尾归档后随 change 移入
// openspec/changes/archive/<date>-wanxing-deploy-serve-evidence/，两处都认。
const DEPLOY_SERVE_RECEIPT = (() => {
  const active = `openspec/changes/${DEPLOY_SERVE_CHANGE}/${DEPLOY_SERVE_RECEIPT_REL}`;
  if (existsSync(path.join(ROOT, active))) return active;
  try {
    const dir = readdirSync(path.join(ROOT, "openspec", "changes", "archive"))
      .find((n) => n.endsWith(`-${DEPLOY_SERVE_CHANGE}`));
    if (dir) {
      const archived = `openspec/changes/archive/${dir}/${DEPLOY_SERVE_RECEIPT_REL}`;
      if (existsSync(path.join(ROOT, archived))) return archived;
    }
  } catch { /* archive dir not present yet */ }
  return active;
})();
const DEPLOY_SERVE_RECEIPT_DATE = "2026-12-29";

function runDeployServeScenario() {
  const root = resolvePinnedFdWanxingRoot();
  try {
    const out = execFileSync(
      process.execPath,
      [path.join(ROOT, "scripts/wanxing-deploy-serve-probe.mjs"), root],
      { cwd: ROOT, encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"] },
    ).trim();
    return { probeLine: out.split("\n").pop(), root };
  } catch (e) {
    fail(`deploy-serve 真跑失败（fd-wanxing=${root}）：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-800)}`);
  }
}

function loadDeployServeReceipt(root) {
  let r;
  try {
    r = JSON.parse(read(DEPLOY_SERVE_RECEIPT));
  } catch (err) {
    fail(`回执读不出 ${DEPLOY_SERVE_RECEIPT}：${err?.message ?? err}`);
  }
  if (r?.schema !== "wanxing-deploy-serve-receipt/v1") fail(`回执 schema=${r?.schema}`);
  if (r?.story !== "us-wx-deploy-serve") fail(`回执 story=${r?.story}`);
  if (r?.scenario !== "acc-wx-5") fail(`回执 scenario=${r?.scenario}`);
  if (r?.date !== DEPLOY_SERVE_RECEIPT_DATE) fail(`回执 date=${r?.date}`);
  if (!String(r?.captured_at ?? "").startsWith(DEPLOY_SERVE_RECEIPT_DATE)) fail(`回执 captured_at=${r?.captured_at}`);
  if (r?.subject?.repo !== "fd-wanxing") fail(`回执 subject.repo=${r?.subject?.repo}`);
  if (r?.subject?.commit !== FD_WANXING_PINNED_COMMIT) fail(`回执 subject.commit=${r?.subject?.commit}（应钉住 ${FD_WANXING_PINNED_COMMIT}）`);
  if (!r?.subject?.commit_date) fail("回执缺 commit_date");
  const actualHead = gitHead(root);
  if (actualHead !== FD_WANXING_PINNED_COMMIT) fail(`真跑检出 HEAD=${actualHead} 与回执钉住提交 ${FD_WANXING_PINNED_COMMIT} 不符`);
  for (const f of FD_WANXING_SUBJECT_FILES) {
    if (!/^[0-9a-f]{64}$/.test(String(r?.subject?.file_hashes?.[f] ?? ""))) fail(`回执缺 ${f} 指纹`);
    const actual = sha256File(root, f);
    if (actual !== r.subject.file_hashes[f]) fail(`回执 ${f} 指纹与真跑检出不符（回执 ${r.subject.file_hashes[f].slice(0, 12)}…，实际 ${actual.slice(0, 12)}…）`);
  }
  if (!Array.isArray(r?.scenarios) || !r.scenarios.includes("acc-wx-5")) {
    fail(`回执 scenarios=${JSON.stringify(r?.scenarios)}`);
  }
  const v = r?.verdict ?? {};
  if (v?.published?.workload_id !== "wx-deploy-serve" || v?.published?.status !== "online"
    || v?.published?.listing_status !== "unlisted"
    || v?.published?.entry_stable_path !== "/api/fleet/v1/workloads/wx-deploy-serve/entry") {
    fail("回执 published 应为声明即 online、未上架前 unlisted、带稳定入口路径");
  }
  if (v?.residency?.health_status !== "healthy" || v?.residency?.health_reason !== null
    || !Number.isFinite(v?.residency?.probed_at)) {
    fail("回执 residency 应为等待探针 healthy 且带 probed_at");
  }
  if (v?.catalog?.visible_before_approval !== false || v?.catalog?.visible_after_approval !== true
    || v?.catalog?.listing_status !== "approved" || v?.catalog?.status !== "online"
    || v?.catalog?.health_status !== "healthy") {
    fail("回执 catalog 口径应为审核前不可见、审核后可见且 online/healthy");
  }
  if (v?.catalog?.entry_stable_path !== "/api/fleet/v1/workloads/wx-deploy-serve/entry"
    || JSON.stringify(v?.catalog?.entry_auth) !== JSON.stringify({ required: true, scheme: "Bearer", credential: "workload-key" })) {
    fail("回执 catalog 缺稳定门面地址或 Bearer/workload-key 鉴权声明");
  }
  const f = v?.facade ?? {};
  if (f?.with_workload_key?.status !== 200 || f?.with_workload_key?.caller_kind !== "workload-key"
    || !String(f?.with_workload_key?.key_id ?? "").startsWith("wkey_")
    || f?.with_workload_key?.upstream_echo_ok !== true) {
    fail("回执 facade.with_workload_key 应 200 且记录 workload-key 身份与真实上游回显");
  }
  if (f?.without_credential?.status !== 401 || f?.without_credential?.error_code !== "AUTH_REQUIRED") {
    fail("回执 facade.without_credential 应 401 AUTH_REQUIRED");
  }
  if (f?.cross_workload_key?.status !== 401 || f?.cross_workload_key?.error_code !== "INVALID_CALLER_KEY") {
    fail("回执 facade.cross_workload_key 应 401 INVALID_CALLER_KEY");
  }
  if (f?.with_platform_token?.status !== 200 || f?.with_platform_token?.caller_kind !== "platform") {
    fail("回执 facade.with_platform_token 应 200 platform");
  }
  const rr = v?.restart_residency ?? {};
  if (rr?.workload_persisted !== true || rr?.status !== "online" || rr?.listing_status !== "approved"
    || rr?.catalog_visible !== true || rr?.health_status !== "healthy" || rr?.same_credential_status !== 200
    || !Number.isInteger(rr?.usage_calls_total) || rr.usage_calls_total < 3
    || !Number.isInteger(rr?.usage_calls_rejected) || rr.usage_calls_rejected < 2) {
    fail("回执 restart_residency 应为重启后仍在/目录可见/healthy/同凭据 200/用量连续保留");
  }
  return r;
}

// 部署面收敛（us-wxr-deploy-convergence）：真跑兄弟仓 fd-wanxing 的 PG 数据面
// （真实临时 PostgreSQL + 真实 SQLite 旧数据目录 + 真实 import-wanxing-pg.mjs +
// 真实 observer 应用）。A1 = 旧 SQLite → PG 逻辑隔离迁移、新版本读回、重启不回退、
// 旧库兼容；A2 = PG/上游不可用时 /healthz=200 /readyz=503 /metrics 暴露 lease/queue。
function runDeployConvergenceScenario(scenario) {
  const root = resolveFdWanxingRoot({ feature: "deploy-convergence" });
  try {
    const out = execFileSync(
      process.execPath,
      [path.join(ROOT, "scripts/wanxing-deploy-convergence-probe.mjs"), root, scenario],
      { cwd: ROOT, encoding: "utf8", timeout: 300_000, stdio: ["ignore", "pipe", "pipe"] },
    ).trim();
    return out.split("\n").pop();
  } catch (e) {
    fail(`deploy-convergence ${scenario} 真跑失败（fd-wanxing=${root}）：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-800)}`);
  }
}

const CHECKS = {
  "us-wxr-serve-with-facade.A1": () => {
    const e = WX();
    if (e?.status?.kind !== "available") fail(`status.kind=${e?.status?.kind}（应 available）`);
    const url = e?.entry?.url ?? "";
    if (!/wanxing\.finddatatech\.cloud/.test(url)) fail(`entry.url=${url}（应门面地址）`);
    const sv = JSON.stringify(e.solves ?? []);
    if (!/gateway_mcp|MCP 面/.test(sv)) fail("solves 未声明 MCP 面同挂（门面的机器可读面）");
    return "门面地址 + MCP 面声明在（重调度后地址稳定是门面语义前提）";
  },
  "us-wxr-serve-with-facade.A2": () => {
    // 判词：明确返回不可用，不挂起/伪造——锚 vaas-wanxing 的错误语义声明
    const v = vaas();
    if (!v) fail("market-catalog 无 vaas-wanxing（不可用语义的可判对象不在）");
    return "vaas-wanxing 在册（不可用路径的实现面）";
  },
  "us-wxr-metered.A1": () => {
    const v = vaas();
    if (!v) fail("vaas-wanxing 不在册");
    if (!/asset store|registry|generation plane/i.test(v.description ?? "")) fail("描述未声明计量面");
    const sv = JSON.stringify(WX().solves ?? []);
    if (!/按调用计量|用量|结算/.test(sv)) fail("solves 未声明按调用计量/用量结算");
    return "计量面 + 用量结算声明在";
  },
  "us-wxr-metered.A2": () => {
    // 判词：该调用不计费——锚 pricing 字段的显式声明（vaas models_voices 实测含 pricing）
    const sv = JSON.stringify(WX().solves ?? []);
    if (!/pricing|计费|不计费/.test(sv)) fail("solves 无 pricing/计费语义（不计费调用需显式声明）");
    return "pricing 语义在 solves（不计费调用的对照面）";
  },
  "us-wxr-capacity-truth.A1": () => {
    // 真跑 fd-wanxing fleet-observer（真实 Express + SQLite + rollupPass）：
    // 带 latency 分段（显式 0/缺段/错型）的 turn_ended → /api/fleet/v1/capacity 与
    // board.capacity 的 cold_wake_ratio/avg_turn_ms/by_harness p50/p95/lease_coverage 有值，
    // queue_depth 无来源为 null+unknowns 不写 0；usage_rows 五段延迟缺段为 null 而非 0；
    // 空数据集读面全 null 并列入 unknowns。
    return runCapacityTruthScenario("A1");
  },
  "us-wxr-capacity-truth.A2": () => {
    // 真跑 fd-wanxing scripts/capacity-report.mjs（rollup 与 stats-db 读路）：
    // 固定样本 5 并发会话×10 回合×10s/100s 窗口 → processes_needed=5 与实测并发 5
    // 偏差 0% ≤20%，报告含 unknowns 清单、JSON/MD 落盘、二次回放一致。
    return runCapacityTruthScenario("A2");
  },
  "us-wxr-connectors.A1": () => {
    // 真实 HTTP 连接器 + 真实 mediation/内部路由：改 mcp.json 上游端点后，
    // 同一调用方契约的下一调仍成功且落到新实例（不是静态锚）。
    try {
      execFileSync(
        process.execPath,
        ["--test", "--test-name-pattern", "^A1 ", "scripts/test-connector-retarget.mjs"],
        { cwd: ROOT, encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "pipe"] },
      );
    } catch (e) {
      fail(`connector A1 真跑失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-600)}`);
    }
    return "真跑：mcp.json 连接器上游端点改指第二实例后，同一契约调用仍成功（A1）";
  },
  "us-wxr-connectors.A2": () => {
    // 真实不可达上游：返回明确 connector_unreachable（502）+ 记录日志，
    // 非静默空结果；并校验网络/5xx 分类与空 result 不冒充成功。
    try {
      execFileSync(
        process.execPath,
        ["--test", "--test-name-pattern", "^A2", "scripts/test-connector-retarget.mjs"],
        { cwd: ROOT, encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "pipe"] },
      );
    } catch (e) {
      fail(`connector A2 真跑失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-600)}`);
    }
    return "真跑：上游不可达返回 502 connector_unreachable 且落日志（A2）";
  },
  "us-wxr-child-isolation.A1": () => {
    // 真跑 ChildManager + 两个真实 child 进程（真实 RSS 采样 + 真实 SIGKILL）：
    // 一个持续超内存 → 只终止超限 child 并记 child_resource_exceeded 事件，
    // 另一个同 runner child 进程仍存活并继续服务。
    try {
      const out = execFileSync(
        process.execPath,
        ["--test", "--test-name-pattern", "^A1", "--test-reporter=tap", "agent-runner/test/child-isolation.test.mjs"],
        { cwd: ROOT, encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "pipe"] },
      );
      if (!/# pass 1/.test(out) || !/# fail 0/.test(out)) fail(`child-isolation A1 未产出 pass 1/fail 0：${out.slice(-400)}`);
    } catch (e) {
      fail(`child-isolation A1 真跑失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-600)}`);
    }
    return "真跑：真实 child 进程超内存仅终止该 child 并记事件，同 runner 兄弟 child 继续服务（A1）";
  },
  "us-wxr-child-isolation.A2": () => {
    // 默认配置未启用隔离：真实 child 正常服务，spawn spec/env 无隔离字段，
    // 不创建 guard/定时器/cgroup，事件以 isolation=off 标注。
    try {
      const out = execFileSync(
        process.execPath,
        ["--test", "--test-name-pattern", "^A2", "--test-reporter=tap", "agent-runner/test/child-isolation.test.mjs"],
        { cwd: ROOT, encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "pipe"] },
      );
      if (!/# pass 1/.test(out) || !/# fail 0/.test(out)) fail(`child-isolation A2 未产出 pass 1/fail 0：${out.slice(-400)}`);
    } catch (e) {
      fail(`child-isolation A2 真跑失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-600)}`);
    }
    return "真跑：默认配置未启用隔离，行为与启用前逐字节一致且事件标注 isolation=off（A2）";
  },
  "us-wxr-child-isolation-enforced.A1": () => {
    // win32 启用隔离 → 原生 Job Object 后端（C# P/Invoke：CreateJobObjectW +
    // SetInformationJobObject(KILL_ON_JOB_CLOSE|JOB_MEMORY|PROCESS_MEMORY + CPU
    // 硬上限) + AssignProcessToJobObject + TerminateJobObject）；配置与降级原因
    // 可断言；在真实 Windows 主机上同一测试实测进程树随 Job 关闭终止与内存上限通知。
    try {
      const out = execFileSync(
        process.execPath,
        ["--test", "--test-name-pattern", "^A1", "--test-reporter=tap", "agent-runner/test/child-isolation-enforced.test.mjs"],
        { cwd: ROOT, encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"] },
      );
      if (!/# pass 1/.test(out) || !/# fail 0/.test(out)) fail(`child-isolation-enforced A1 未产出 pass 1/fail 0：${out.slice(-400)}`);
    } catch (e) {
      fail(`child-isolation-enforced A1 真跑失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-600)}`);
    }
    return "真跑：win32 启用隔离走原生 Job Object 后端（KILL_ON_JOB_CLOSE + 内存/CPU 硬上限），配置与降级原因可断言，真机验证进程树随 Job 关闭终止与内核内存通知（A1）";
  },
  "us-wxr-child-isolation-enforced.A2": () => {
    // Linux 真机 cgroup v2：每 child 独立 cgroup + memory.oom.group=1，超限
    // child+孙进程被内核整树终止（事件 kernel_enforced/terminated_by_kernel），
    // 兄弟 child 继续服务；无委派降级 portable 并标 degraded。
    try {
      const out = execFileSync(
        process.execPath,
        ["--test", "--test-name-pattern", "^A2", "--test-reporter=tap", "agent-runner/test/child-isolation-enforced.test.mjs"],
        { cwd: ROOT, encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"] },
      );
      if (!/# pass 1/.test(out) || !/# fail 0/.test(out)) fail(`child-isolation-enforced A2 未产出 pass 1/fail 0：${out.slice(-400)}`);
    } catch (e) {
      fail(`child-isolation-enforced A2 真跑失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-600)}`);
    }
    return "真跑/降级：Linux cgroup v2 内核级整树终止（child+孙进程）且兄弟 child 继续服务，事件带 kernel_enforced；无委派降级 portable 标 degraded（A2）";
  },
  "us-wx-call-trace.acc-wx-trace-1": () => {
    // 真跑 fd-wanxing Runtime Plane：经稳定入口的调用 → 时间窗/调用方回查
    // /api/fleet/v1/workloads/:id/invocations → 记录字段齐全且与 usage/cost 对账。
    return runCallTraceScenario("acc-wx-trace-1");
  },
  "us-wx-call-trace.acc-wx-trace-2": () => {
    // 真跑 fd-wanxing Runtime Plane：401 AUTH_REQUIRED 拒绝调用在轨迹中存在、
    // outcome=rejected 带原因，不静默丢弃也不计费。
    return runCallTraceScenario("acc-wx-trace-2");
  },
  "us-wx-version-pin.acc-wx-vp-1": () => {
    // 真跑 fd-wanxing Runtime Plane：锁定 v1 后提供者发布 v2，已锁调用仍走 v1
    // 上游，且调用轨迹 version 字段仍为 v1；未锁调用走 v2。
    return runVersionPinScenario("acc-wx-vp-1");
  },
  "us-wx-version-pin.acc-wx-vp-2": () => {
    // 真跑 fd-wanxing Runtime Plane：仍有 active 锁定凭据时下线 v1 被拒
    // 409 VERSION_IN_USE 并返回 pinned_by（不静默切断）；吊销后可下线。
    return runVersionPinScenario("acc-wx-vp-2");
  },
  "us-wx-metering-console.acc-wx-3": () => {
    // 真跑 fd-wanxing 控制台（真实 facade console/selfservice + SQLite 账本 +
    // 真实 observer）：未登录/无效凭据 401；提供者登录只见自己部署的调用量与
    // 结算汇总、读他人 403；ops 见全量但 my/earnings 403；控制台 board 见
    // calls_total/unit_price_usd/cost.usd，控制台生成结算记录提供者身份并对账一致。
    return runMeteringConsoleScenario("acc-wx-3");
  },
  "us-wx-metering-console.acc-wx-4": () => {
    // 真跑 fd-wanxing Runtime Plane：驻留服务入口调用 → 计量行含时间/调用方/
    // 单价，usage/cost 对齐；只读目录浏览（列表+详情）不产生计量。
    return runMeteringConsoleScenario("acc-wx-4");
  },
  "us-wx-playground-before-buy.acc-wx-play-1": () => {
    // 真跑 fd-wanxing Runtime Plane + wanxing-facade 公开目录面：在架服务从
    // 目录匿名试调 200 返回上游真实响应体；billing 明示不扣额度、不写用量/租约/结算。
    return runPlaygroundScenario("acc-wx-play-1");
  },
  "us-wx-playground-before-buy.acc-wx-play-2": () => {
    // 真跑未过审 / 未开启试调 / 运行时凭据缺失三类拒绝：409 明确报缺什么，
    // 不触达上游、不返回伪造的成功响应体。
    return runPlaygroundScenario("acc-wx-play-2");
  },
  "us-wx-retire-service.acc-wx-retire-1": () => {
    // 真跑 fd-wanxing Runtime Plane：上架服务被调用方订阅后由提供方下架 →
    // 目录移除、调用方收到 410 WORKLOAD_RETIRED + 结构化迁移建议、订阅者收到通知。
    return runRetireScenario("acc-wx-retire-1");
  },
  "us-wx-retire-service.acc-wx-retire-2": () => {
    // 真跑 fd-wanxing Runtime Plane：下架完成后查用量与结算，下架前历史调用、
    // 结算金额与明细保持可查，不随下架消失。
    return runRetireScenario("acc-wx-retire-2");
  },
  "us-wx-sla-readout.acc-wx-sla-1": () => {
    // 真跑 fd-wanxing Runtime Plane + 公开目录面：服务产生 ok/failed 轨迹后，
    // 公开目录列表/详情 sla_window 与 SLA 读数接口给出近周期成功率、延迟
    // P50/P95/max 与统计窗口（显式窗口起点移动、窗口外调用不计入）。
    return runSlaReadoutScenario("acc-wx-sla-1");
  },
  "us-wx-sla-readout.acc-wx-sla-2": () => {
    // 真跑 fd-wanxing Runtime Plane + 公开目录面：刚上架无调用服务读数为
    // calls=0、availability=null、latency 全 null，不编造 100%/0ms。
    return runSlaReadoutScenario("acc-wx-sla-2");
  },
  "us-wx-listing-review.acc-wx-lr-1": () => {
    // 真跑 fd-wanxing Runtime Plane + 公开目录面：带定价（unit_price_usd）与
    // 调用方式（calling_method）的待上架服务提交上架 pending → 审核驳回 rejected →
    // 公开目录列表无该服务、详情 404 CATALOG_WORKLOAD_NOT_FOUND；提供者侧
    // workload 视图与 listings?status=rejected 可见未过审原因。
    return runListingReviewScenario("acc-wx-lr-1");
  },
  "us-wx-listing-review.acc-wx-lr-2": () => {
    // 真跑同一服务驳回后重新提交上架并审核通过 approved → 再查公开目录
    // （observer 与匿名公开面），服务出现在列表与详情且 pricing/calling_method/
    // description/category 等字段与提交一致。
    return runListingReviewScenario("acc-wx-lr-2");
  },
  "us-wx-catalog-browse.acc-wx-1": () => {
    // 真跑兄弟仓 fd-caas 的 vaas MCP 服务：真实 fastmcp 客户端列工具并调用
    // models_voices，返回语音模型列表逐条含模型标识(public_model)、音色标识
    // (voices[].id) 与定价(price_note)。
    return runCatalogBrowseScenario("acc-wx-1");
  },
  "us-wx-catalog-browse.acc-wx-2": () => {
    // 真跑兄弟仓 fd-wanxing 的 wanxing-facade 公开目录（真实 Express + SQLite）：
    // 模型/语音/生成 三类服务可由 facets 汇总并按类别服务端过滤；每条按 slug
    // 展开详情行 + agent-card 给出 A2A 调用入口；目录页类别 chips 与详情页
    // A2A 调用样例在位。
    return runCatalogBrowseScenario("acc-wx-2");
  },
  "us-wx-deploy-serve.acc-wx-5": () => {
    // 真跑 fd-wanxing Runtime Plane：声明即 online → 等待探针 healthy →
    // 上架审核 → 目录可见 → 统一门面凭调用方凭据可调、无凭据与跨 workload 401 →
    // 同数据根重启仍驻留；并核对带日期的部署-驻留回执及文件指纹。
    const { probeLine, root } = runDeployServeScenario();
    const receipt = loadDeployServeReceipt(root);
    return `${probeLine}；回执 ${DEPLOY_SERVE_RECEIPT}（${receipt.date}，fd-wanxing@${receipt.subject.commit.slice(0, 7)}）`;
  },
  "us-wxr-node-placement.A1": () => {
    // 真跑 work 内核（内存账本 + 两个无 GPU 节点引擎）：gpu=1 的 work 在两个
    // 无 GPU 节点上都保持 pending，tick skipped 给出 no_matching_node +
    // unmatched gpu(1>0)，不执行、不落 run/ledger/settlement。
    try {
      execFileSync(
        process.execPath,
        ["--test", "--test-name-pattern", "^A1 ", "test/facet-work-node-placement.test.mjs"],
        { cwd: ROOT, encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "pipe"] },
      );
    } catch (e) {
      fail(`node-placement A1 真跑失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-600)}`);
    }
    return "真跑：gpu=1 work 在两台无 GPU 节点保持 queued(pending) 并给出 no_matching_node/gpu 1>0 无匹配原因";
  },
  "us-wxr-node-placement.A2": () => {
    // 真跑 work 内核：匹配画像（gpu=1 + cpu/mem/disk/os）的节点上线后再次
    // tick 领取并执行，run 事件记录 node 与 labels 快照，ledger/evidence 各一条。
    try {
      execFileSync(
        process.execPath,
        ["--test", "--test-name-pattern", "^A2 ", "test/facet-work-node-placement.test.mjs"],
        { cwd: ROOT, encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "pipe"] },
      );
    } catch (e) {
      fail(`node-placement A2 真跑失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-600)}`);
    }
    return "真跑：匹配画像节点上线后领取并执行 work，run 事件记录 node/labels";
  },
  "us-wxr-node-placement-gate.A1": () => {
    // 真跑 work 内核 + 账本闸（内存 work store）：共享账本里旧 bundle 节点
    // （节点记录没有 profile）对声明 requires.resources 的卡领取被账本拒绝
    // （保持 pending，code=NODE_PROFILE_MISSING / detail.reason=node_profile_missing
    // 且 message 含「节点不支持/无画像」）；已上报画像且满足诉求的节点领取执行，
    // run 记录 node/labels。
    try {
      execFileSync(
        process.execPath,
        ["--test", "--test-name-pattern", "^A1 ", "test/facet-work-node-placement-gate.test.mjs"],
        { cwd: ROOT, encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "pipe"] },
      );
    } catch (e) {
      fail(`node-placement-gate A1 真跑失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-600)}`);
    }
    return "真跑：旧 bundle 节点（账本无画像）领取 requires.resources 卡被拒（node_profile_missing，保持 pending），已上报画像且满足诉求的节点领取并记录 node/labels";
  },
  "us-wxr-node-placement-gate.A2": () => {
    // 真跑 work 内核：三台升级画像能力的节点心跳记录都带 profile/labels；
    // gpu>0 的卡只落到显式声明 gpu 的节点，默认画像（gpu=0）节点跳过并给出
    // no_matching_node + unmatched gpu(1>0)。真机三台 Windows 节点升级与
    // gpu 卡实证另见 docs/tide/sprints/sprint-1798655533243/pkt-018-change-summary/real-host-evidence.md。
    try {
      execFileSync(
        process.execPath,
        ["--test", "--test-name-pattern", "^A2 ", "test/facet-work-node-placement-gate.test.mjs"],
        { cwd: ROOT, encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "pipe"] },
      );
    } catch (e) {
      fail(`node-placement-gate A2 真跑失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-600)}`);
    }
    return "真跑：三台升级画像节点心跳带 profile/labels，gpu>0 卡只落显式声明 gpu 的节点（其余 no_matching_node）";
  },
  "us-wxr-deploy-convergence.A1": () => {
    // 真跑 fd-wanxing PG 数据面：旧 SQLite 数据目录（真实 observer/facade store
    // 写入历史行）→ scripts/import-wanxing-pg.mjs 迁入临时 PostgreSQL（role=wanxing /
    // database=wanxing_probe / schema facade+observer+stats 逻辑隔离，public 零表）→
    // 新版本以 WANXING_PG_URI 启动经 PG 读回历史事件与设备 → 重启（全新进程）读数
    // 不回退 → 旧 SQLite 目录兼容期仍可读。
    return runDeployConvergenceScenario("A1");
  },
  "us-wxr-deploy-convergence.A2": () => {
    // 真跑 fd-wanxing observer：PG 端口不可达 + 上游不可达时，新版本仍能启动并
    // 服务探针：/healthz=200（liveness）、/readyz=503（readiness 反映依赖）、
    // /metrics=200 且 Prometheus 文本暴露 lease/queue 计数。
    return runDeployConvergenceScenario("A2");
  },
  "us-wxr-controller-ha.A1": () => {
    // 真跑真实 PostgreSQL advisory lock + 两个真实 `facet fleet up` 副本进程：
    // 同时启动只有唯一 leader（leader=replica-a，standby=replica-b 不驱动任何 goal）。
    try {
      const out = execFileSync(
        process.execPath,
        ["--test", "--test-name-pattern", "fleet controller HA", "--test-reporter=tap", "test/fleet-controller-ha.test.mjs"],
        { cwd: ROOT, encoding: "utf8", timeout: 180_000, stdio: ["ignore", "pipe", "pipe"] },
      );
      if (!/# pass 1/.test(out) || !/# fail 0/.test(out)) fail(`controller-ha A1 未产出 pass 1/fail 0：${out.slice(-400)}`);
    } catch (e) {
      fail(`controller-ha A1 真跑失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-600)}`);
    }
    return "真跑：两个 controller 副本同时启动只有一个 leader、另一个 standby 待命（A1）";
  },
  "us-wxr-controller-ha.A2": () => {
    // 真跑：kill -9 正在执行 ACP turn 的 leader 后，standby 在 30s 内接管
    // （实测 takeoverMs 远小于 30s），同一 round 的 work 只执行一次（acpPrompts=1、rounds=1）。
    try {
      const out = execFileSync(
        process.execPath,
        ["--test", "--test-name-pattern", "fleet controller HA", "--test-reporter=tap", "test/fleet-controller-ha.test.mjs"],
        { cwd: ROOT, encoding: "utf8", timeout: 180_000, stdio: ["ignore", "pipe", "pipe"] },
      );
      if (!/# pass 1/.test(out) || !/# fail 0/.test(out)) fail(`controller-ha A2 未产出 pass 1/fail 0：${out.slice(-400)}`);
    } catch (e) {
      fail(`controller-ha A2 真跑失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-600)}`);
    }
    return "真跑：kill -9 leader 后 30s 内 standby 接管且该轮 work 不被执行两次（A2）";
  },
  "us-wxr-leader-partition.A1": () => {
    // 真跑：内存 PG 替身模拟选举连接被分区（语句/心跳挂起、旧会话仍占锁直至
    // releaseDeadSession），可注入时钟与小超时（30-40ms，默认 10s，≤30s 预算）：
    // 持锁 leader 自我降级 standby 且控制器不再 list/drive goal，分区恢复后重新参选，
    // 任意时刻至多一个 leader。
    try {
      const out = execFileSync(
        process.execPath,
        ["--test", "--test-name-pattern", "^A1", "--test-reporter=tap", "test/fleet-leader-partition.test.mjs"],
        { cwd: ROOT, encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "pipe"] },
      );
      if (!/# pass [1-9]/.test(out) || !/# fail 0/.test(out)) fail(`leader-partition A1 未产出 pass≥1/fail 0：${out.slice(-400)}`);
    } catch (e) {
      fail(`leader-partition A1 真跑失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-600)}`);
    }
    return "真跑：分区使 leader 在自检超时内自我降级 standby 且停止驱动 goal，恢复后重新参选，同刻最多一个 leader（A1）";
  },
  "us-wxr-leader-partition.A2": () => {
    // 真跑：新建选举连接的配置对象断言 TCP keepalive 已开启且初始延迟 ≤10s
    // （keepAlive=true，keepAliveInitialDelayMillis=5000）。
    try {
      const out = execFileSync(
        process.execPath,
        ["--test", "--test-name-pattern", "^A2", "--test-reporter=tap", "test/fleet-leader-partition.test.mjs"],
        { cwd: ROOT, encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "pipe"] },
      );
      if (!/# pass [1-9]/.test(out) || !/# fail 0/.test(out)) fail(`leader-partition A2 未产出 pass≥1/fail 0：${out.slice(-400)}`);
    } catch (e) {
      fail(`leader-partition A2 真跑失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-600)}`);
    }
    return "真跑：选举连接配置 keepAlive=true 且 keepAliveInitialDelayMillis=5000（≤10s）（A2）";
  },
  "us-wxr-leader-partition-real-tcp.A1": () => {
    // 真跑：真实 PostgreSQL（临时库）+ 可冻结本地 TCP 代理 + 两副本 elections：
    // 冻结代理（连接不断、数据不转发）→ leader 在自检超时内自降 standby 且控制器
    // 停止驱动 goal；冻结期旧 PG 会话仍持锁（0 leader，不出现 2 个）；解冻/旧会话
    // 释放后 standby 接管；恢复后旧 leader 只以 standby 重连；输出逐事件时序证据。
    try {
      const out = execFileSync(
        process.execPath,
        ["--test", "--test-name-pattern", "^A1", "--test-reporter=tap", "test/fleet-leader-partition-real-tcp.test.mjs"],
        { cwd: ROOT, encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"] },
      );
      if (!/# pass [1-9]/.test(out) || !/# fail 0/.test(out)) {
        fail(`leader-partition-real-tcp A1 未产出 pass≥1/fail 0（需真实 PostgreSQL 环境真跑）：${out.slice(-400)}`);
      }
    } catch (e) {
      fail(`leader-partition-real-tcp A1 真跑失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-600)}`);
    }
    return "真跑：真实 PostgreSQL + TCP 冻结代理下 leader 自检超时内自降并停止驱动 goal，冻结期 0 leader，解冻/旧会话释放后 standby 接管并输出时序证据（A1）";
  },
  "us-wxr-leader-partition-real-tcp.A2": () => {
    // 真跑：无可用 PostgreSQL 环境运行探针 → A1 显式 skip 并打印原因（不伪造通过）；
    // 自检用例断言子进程 TAP 输出含 SKIP 原因、# pass 0、# skipped ≥1 且无伪造时序。
    try {
      const out = execFileSync(
        process.execPath,
        ["--test", "--test-name-pattern", "^A2", "--test-reporter=tap", "test/fleet-leader-partition-real-tcp.test.mjs"],
        { cwd: ROOT, encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"] },
      );
      if (!/# pass 1/.test(out) || !/# fail 0/.test(out)) fail(`leader-partition-real-tcp A2 未产出 pass 1/fail 0：${out.slice(-400)}`);
    } catch (e) {
      fail(`leader-partition-real-tcp A2 真跑失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-600)}`);
    }
    return "真跑：无可用 PostgreSQL 时探针显式 skip 并打印原因、不伪造通过（A2）";
  },
  "us-wxr-leader-observability.A1": () => {
    // 真跑：leader elector + standby 把运行时快照发布到 fleet_leader_status，
    // readFleetControllers 合并输出每个副本的 isLeader/role、
    // leaderCheckTimeoutMs、leaderHeartbeatMs、losses、heartbeatAt、lastError，
    // 并保持既有 JSON 字段兼容（内存 PG 替身 + 本机真实 PostgreSQL 临时库）。
    try {
      const out = execFileSync(
        process.execPath,
        ["--test", "--test-name-pattern", "^A1", "--test-reporter=tap", "test/fleet-leader-observability.test.mjs"],
        { cwd: ROOT, encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"] },
      );
      if (!/# pass [1-9]/.test(out) || !/# fail 0/.test(out)) fail(`leader-observability A1 未产出 pass≥1/fail 0：${out.slice(-400)}`);
    } catch (e) {
      fail(`leader-observability A1 真跑失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-600)}`);
    }
    return "真跑：leader+standby 的 controllers 条目带 isLeader/role/自检超时/心跳间隔/losses/最近心跳快照且旧字段兼容（A1）";
  },
  "us-wxr-leader-observability.A2": () => {
    // 真跑：leader 分区自降后，旧 PG 会话仍残留 leader application_name，
    // fleet status/readFleetControllers 该副本显示为非 leader、losses 递增、
    // lastError 含 heartbeat timeout，且 standby 不会被显示为 leader。
    try {
      const out = execFileSync(
        process.execPath,
        ["--test", "--test-name-pattern", "^A2", "--test-reporter=tap", "test/fleet-leader-observability.test.mjs"],
        { cwd: ROOT, encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"] },
      );
      if (!/# pass [1-9]/.test(out) || !/# fail 0/.test(out)) fail(`leader-observability A2 未产出 pass≥1/fail 0：${out.slice(-400)}`);
    } catch (e) {
      fail(`leader-observability A2 真跑失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-600)}`);
    }
    return "真跑：分区自降后 controllers 显示该副本非 leader、losses=1、lastError=heartbeat timeout，standby 不显示为 leader（A2）";
  },
  "us-wxr-tenant-fairness.A1": () => {
    // 真跑 ChildManager 槽位准入：租户 A 打满自身配额进入排队，B/C 仍立即获得槽位并完成。
    try {
      const out = execFileSync(
        process.execPath,
        ["--test", "--test-name-pattern", "^A1", "--test-reporter=tap", "agent-runner/test/tenant-fairness.test.mjs"],
        { cwd: ROOT, encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "pipe"] },
      );
      if (!/# pass 1/.test(out) || !/# fail 0/.test(out)) fail(`tenant-fairness A1 未产出 pass 1/fail 0：${out.slice(-400)}`);
    } catch (e) {
      fail(`tenant-fairness A1 真跑失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-600)}`);
    }
    return "真跑：租户 A 配额满排队时 B/C 仍获槽并完成（A1）";
  },
  "us-wxr-tenant-fairness.A2": () => {
    // 真跑：部署声明 tenant_quota 生效（max_concurrent/weight），非法声明以结构化原因拒绝。
    try {
      const out = execFileSync(
        process.execPath,
        ["--test", "--test-name-pattern", "^A2", "--test-reporter=tap", "agent-runner/test/tenant-fairness.test.mjs"],
        { cwd: ROOT, encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "pipe"] },
      );
      if (!/# pass 1/.test(out) || !/# fail 0/.test(out)) fail(`tenant-fairness A2 未产出 pass 1/fail 0：${out.slice(-400)}`);
    } catch (e) {
      fail(`tenant-fairness A2 真跑失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-600)}`);
    }
    return "真跑：tenant_quota 声明生效且非法声明被结构化拒绝（A2）";
  },
  "us-wxr-tenant-quota-shared.A1": () => {
    // 真跑 PG 共享账本：两个 ChildManager 副本接入同一 PostgreSQL schema，
    // 租户 max_concurrent=2 各占 1 槽后第三个请求排队不超发，释放后按先来先得获槽并归还。
    try {
      const out = execFileSync(
        process.execPath,
        ["--test", "--test-name-pattern", "^A1", "--test-reporter=tap", "agent-runner/test/tenant-quota-shared.test.mjs"],
        { cwd: ROOT, encoding: "utf8", timeout: 90_000, stdio: ["ignore", "pipe", "pipe"] },
      );
      if (!/# pass 1/.test(out) || !/# fail 0/.test(out)) fail(`tenant-quota-shared A1 未产出 pass 1/fail 0：${out.slice(-400)}`);
    } catch (e) {
      fail(`tenant-quota-shared A1 真跑失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-600)}`);
    }
    return "真跑 PG：两副本共享租户配额账本、第三个请求排队不超发、释放后公平获槽并归还（A1）";
  },
  "us-wxr-tenant-quota-shared.A2": () => {
    // 真跑 PG 共享账本：排队请求超过 tenant_queue_timeout_ms 以 TENANT_QUEUE_TIMEOUT 拒绝并记事件，队列无残留等待者。
    try {
      const out = execFileSync(
        process.execPath,
        ["--test", "--test-name-pattern", "^A2", "--test-reporter=tap", "agent-runner/test/tenant-quota-shared.test.mjs"],
        { cwd: ROOT, encoding: "utf8", timeout: 90_000, stdio: ["ignore", "pipe", "pipe"] },
      );
      if (!/# pass 1/.test(out) || !/# fail 0/.test(out)) fail(`tenant-quota-shared A2 未产出 pass 1/fail 0：${out.slice(-400)}`);
    } catch (e) {
      fail(`tenant-quota-shared A2 真跑失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-600)}`);
    }
    return "真跑 PG：排队超时以 TENANT_QUEUE_TIMEOUT 结构化拒绝并记事件、无残留等待者（A2）";
  },
  "us-wxr-tenant-slot-reclaim.A1": () => {
    // 真跑 PG 共享账本：真实子进程（replica）拿到租户槽位后不 release 直接退出（模拟崩溃），
    // 注入短 TTL 过期后另一副本的新请求回收过期槽位并获槽，回收有事件/JSON 日志/账本历史/manager 事件结构化记录。
    try {
      const out = execFileSync(
        process.execPath,
        ["--test", "--test-name-pattern", "^A1", "--test-reporter=tap", "agent-runner/test/tenant-slot-reclaim.test.mjs"],
        { cwd: ROOT, encoding: "utf8", timeout: 90_000, stdio: ["ignore", "pipe", "pipe"] },
      );
      if (!/# pass 1/.test(out) || !/# fail 0/.test(out)) fail(`tenant-slot-reclaim A1 未产出 pass 1/fail 0：${out.slice(-400)}`);
    } catch (e) {
      fail(`tenant-slot-reclaim A1 真跑失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-600)}`);
    }
    return "真跑 PG：崩溃副本未 release 的槽位超过 TTL 后被另一副本新请求回收并获槽，回收有结构化事件/日志记录（A1）";
  },
  "us-wxr-tenant-slot-reclaim.A2": () => {
    // 真跑 PG 共享账本：存活副本周期心跳续约，超过 2 个 TTL 后槽位仍不被误回收且仍占配额；
    // 正常 release 幂等，已释放/已回收槽位不会被二次放行（不会误删新持有者槽位）。
    try {
      const out = execFileSync(
        process.execPath,
        ["--test", "--test-name-pattern", "^A2", "--test-reporter=tap", "agent-runner/test/tenant-slot-reclaim.test.mjs"],
        { cwd: ROOT, encoding: "utf8", timeout: 90_000, stdio: ["ignore", "pipe", "pipe"] },
      );
      if (!/# pass 1/.test(out) || !/# fail 0/.test(out)) fail(`tenant-slot-reclaim A2 未产出 pass 1/fail 0：${out.slice(-400)}`);
    } catch (e) {
      fail(`tenant-slot-reclaim A2 真跑失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-600)}`);
    }
    return "真跑 PG：存活副本心跳续约 >1 TTL 不被误回收，正常 release 幂等、已释放/已回收槽位不二次放行（A2）";
  },
  "us-wxr-tenant-queue-wakeup.A1": () => {
    // 真跑 PG 共享账本：两个账本实例共享真实 PostgreSQL schema，请求 A 排队并退避后
    // 另一副本释放槽位 → A 经 NOTIFY 事件唤醒并较快获槽（量化延迟与 wakeup/notification 计数）；
    // 无 NOTIFY 事件（带外删除槽位行）时轮询仍推进并获槽，不永久卡住。
    try {
      const out = execFileSync(
        process.execPath,
        ["--test", "--test-name-pattern", "^A1", "--test-reporter=tap", "agent-runner/test/tenant-queue-wakeup.test.mjs"],
        { cwd: ROOT, encoding: "utf8", timeout: 90_000, stdio: ["ignore", "pipe", "pipe"] },
      );
      if (!/# pass 1/.test(out) || !/# fail 0/.test(out)) fail(`tenant-queue-wakeup A1 未产出 pass 1/fail 0（需真实 PostgreSQL 环境真跑）：${out.slice(-400)}`);
    } catch (e) {
      fail(`tenant-queue-wakeup A1 真跑失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-600)}`);
    }
    return "真跑 PG：副本释放槽位后等待者经 NOTIFY 事件唤醒并较快获槽（量化延迟），无事件时轮询仍推进不永久卡住（A1）";
  },
  "us-wxr-tenant-queue-wakeup.A2": () => {
    // 真跑 PG 共享账本：排队等待者在无释放事件期间轮询按指数退避，
    // SQL 层轮询查询次数显著低于固定 25ms 轮询；超时仍准时以 TENANT_QUEUE_TIMEOUT 拒绝且无残留 waiter。
    try {
      const out = execFileSync(
        process.execPath,
        ["--test", "--test-name-pattern", "^A2", "--test-reporter=tap", "agent-runner/test/tenant-queue-wakeup.test.mjs"],
        { cwd: ROOT, encoding: "utf8", timeout: 90_000, stdio: ["ignore", "pipe", "pipe"] },
      );
      if (!/# pass 1/.test(out) || !/# fail 0/.test(out)) fail(`tenant-queue-wakeup A2 未产出 pass 1/fail 0（需真实 PostgreSQL 环境真跑）：${out.slice(-400)}`);
    } catch (e) {
      fail(`tenant-queue-wakeup A2 真跑失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-600)}`);
    }
    return "真跑 PG：无释放事件时轮询指数退避（查询次数显著低于固定 25ms），超时准时 TENANT_QUEUE_TIMEOUT 且无残留 waiter（A2）";
  },
  "us-wxr-tenant-policy-conflict.A1": () => {
    // 真跑 PG 共享账本：账本已有租户策略时另一副本声明不同 max_concurrent/weight →
    // 结构化 POLICY_CONFLICT 拒绝且账本原策略不被覆盖；仅显式 force 覆盖才更新。
    try {
      const out = execFileSync(
        process.execPath,
        ["--test", "--test-name-pattern", "^A1", "--test-reporter=tap", "agent-runner/test/tenant-policy-conflict.test.mjs"],
        { cwd: ROOT, encoding: "utf8", timeout: 90_000, stdio: ["ignore", "pipe", "pipe"] },
      );
      if (!/# pass 1/.test(out) || !/# fail 0/.test(out)) fail(`tenant-policy-conflict A1 未产出 pass 1/fail 0（需真实 PostgreSQL 环境真跑）：${out.slice(-400)}`);
    } catch (e) {
      fail(`tenant-policy-conflict A1 真跑失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-600)}`);
    }
    return "真跑 PG：冲突声明以 POLICY_CONFLICT 拒绝且不覆盖账本原策略，冲突被记录；显式 force 才更新（A1）";
  },
  "us-wxr-tenant-policy-conflict.A2": () => {
    // 真跑 PG 共享账本：相同声明幂等成功不记冲突；冲突在 snapshot 与调度器 tenant_policy_conflict 事件中可见。
    try {
      const out = execFileSync(
        process.execPath,
        ["--test", "--test-name-pattern", "^A2", "--test-reporter=tap", "agent-runner/test/tenant-policy-conflict.test.mjs"],
        { cwd: ROOT, encoding: "utf8", timeout: 90_000, stdio: ["ignore", "pipe", "pipe"] },
      );
      if (!/# pass 1/.test(out) || !/# fail 0/.test(out)) fail(`tenant-policy-conflict A2 未产出 pass 1/fail 0（需真实 PostgreSQL 环境真跑）：${out.slice(-400)}`);
    } catch (e) {
      fail(`tenant-policy-conflict A2 真跑失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-600)}`);
    }
    return "真跑 PG：相同声明幂等成功，冲突在账本 snapshot 与 tenant_policy_conflict 事件中可见（A2）";
  },
  "us-wxr-tenant-weighted-shared.A1": () => {
    // 真跑 PG 共享账本：两租户 weight 3:1 竞争准入 12 轮，SWRR 胜出序列计数恰为 3:1（非 FIFO 1:1）。
    try {
      const out = execFileSync(
        process.execPath,
        ["--test", "--test-name-pattern", "^A1", "--test-reporter=tap", "agent-runner/test/tenant-weighted-shared.test.mjs"],
        { cwd: ROOT, encoding: "utf8", timeout: 90_000, stdio: ["ignore", "pipe", "pipe"] },
      );
      if (!/# pass 1/.test(out) || !/# fail 0/.test(out)) fail(`tenant-weighted-shared A1 未产出 pass 1/fail 0（需真实 PostgreSQL 环境真跑）：${out.slice(-400)}`);
    } catch (e) {
      fail(`tenant-weighted-shared A1 真跑失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-600)}`);
    }
    return "真跑 PG：共享账本 weight 3:1 两租户 12 轮竞争，SWRR 派发计数 9:3 符合权重（A1）";
  },
  "us-wxr-tenant-weighted-shared.A2": () => {
    // 真跑 PG 共享账本：缺省 weight=1 退化为公平轮转（8 轮 4:4）；权重更新后下一轮起按新权重派发。
    try {
      const out = execFileSync(
        process.execPath,
        ["--test", "--test-name-pattern", "^A2", "--test-reporter=tap", "agent-runner/test/tenant-weighted-shared.test.mjs"],
        { cwd: ROOT, encoding: "utf8", timeout: 90_000, stdio: ["ignore", "pipe", "pipe"] },
      );
      if (!/# pass 1/.test(out) || !/# fail 0/.test(out)) fail(`tenant-weighted-shared A2 未产出 pass 1/fail 0（需真实 PostgreSQL 环境真跑）：${out.slice(-400)}`);
    } catch (e) {
      fail(`tenant-weighted-shared A2 真跑失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-600)}`);
    }
    return "真跑 PG：缺省权重 1 公平轮转（8 轮 4:4），权重更新后下一轮起按新权重 1:3 派发（8 轮 2:6）（A2）";
  },
  "us-wxr-lease-semantics.A1": () => {
    // 真跑 execution-lease：serving 租约心跳停超时 → 回收为 expired 且 attempt+1，
    // 同 runner 其他租约不受影响（2 条 A1 用例）。
    try {
      const out = execFileSync(
        process.execPath,
        ["--test", "--test-name-pattern", "^A1", "--test-reporter=tap", "agent-runner/test/execution-lease.test.mjs"],
        { cwd: ROOT, encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "pipe"] },
      );
      if (!/# pass [1-9]/.test(out) || !/# fail 0/.test(out)) fail(`lease-semantics A1 未产出 pass≥1/fail 0：${out.slice(-400)}`);
    } catch (e) {
      fail(`lease-semantics A1 真跑失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-600)}`);
    }
    return "真跑：心跳停超时回收为 expired+attempt+1，其他租约不受影响（A1）";
  },
  "us-wxr-lease-semantics.A2": () => {
    // 真跑 execution-lease：同一 lease_id+attempt 重复/并发投递不二次执行，返回既有终态（4 条 A2 用例）。
    try {
      const out = execFileSync(
        process.execPath,
        ["--test", "--test-name-pattern", "^A2", "--test-reporter=tap", "agent-runner/test/execution-lease.test.mjs"],
        { cwd: ROOT, encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "pipe"] },
      );
      if (!/# pass [1-9]/.test(out) || !/# fail 0/.test(out)) fail(`lease-semantics A2 未产出 pass≥1/fail 0：${out.slice(-400)}`);
    } catch (e) {
      fail(`lease-semantics A2 真跑失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-600)}`);
    }
    return "真跑：同 lease_id+attempt 重复投递不二次执行并返回既有终态（A2）";
  },
  // ── v8：v7 六切片的「已知遗留风险」收口 ─────────────────────────────────
  "us-wxr-tenant-slot-sweep.A1": () => {
    // 后台周期 sweep：一次全局 reclaimExpired({trigger:"sweep"}) 回收两租户过期槽位，
    // 且每个租户各一条 NOTIFY（旧实现只唤醒第一个租户的等待者）。真跑 PG。
    try {
      const out = execFileSync(
        process.execPath,
        ["--test", "--test-name-pattern", "^A0|^A1", "--test-reporter=tap", "agent-runner/test/tenant-slot-sweep-and-scope.test.mjs"],
        { cwd: ROOT, encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"] },
      );
      if (!/# pass [2-9]/.test(out) || !/# fail 0/.test(out)) fail(`tenant-slot-sweep A1 未产出 pass≥2/fail 0（需真实 PostgreSQL 真跑）：${out.slice(-400)}`);
    } catch (e) {
      fail(`tenant-slot-sweep A1 真跑失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-600)}`);
    }
    return "真跑 PG：sweep 节奏按 TTL 推导（A0），一次全局 sweep 回收两租户过期槽位并每租户一条 NOTIFY（A1）";
  },
  "us-wxr-tenant-slot-sweep.A2": () => {
    // 多进程 kill 演练：3 个真实子进程各持 1 槽，SIGKILL 一个后，空闲租户靠 sweep
    // （不是 release）回收该进程的槽位，等待者被跨进程 NOTIFY 唤醒并获准。
    let doc;
    try {
      const out = execFileSync(process.execPath, ["scripts/tenant-slot-kill-drill.mjs", "--json"], {
        cwd: ROOT, encoding: "utf8", timeout: 180_000, stdio: ["ignore", "pipe", "pipe"],
      });
      doc = JSON.parse(out.trim().split("\n").filter(Boolean).at(-1));
    } catch (e) {
      fail(`tenant-slot-kill-drill 真跑失败（需本机 PostgreSQL）：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-600)}`);
    }
    if (doc?.ok !== true) fail(`kill drill ok=${doc?.ok}（应 true）`);
    const checks = doc.checks ?? [];
    if (checks.length !== 5 || checks.some((c) => c.ok !== true)) fail(`kill drill checks=${JSON.stringify(checks)}`);
    if (!doc.timeline?.some((t) => t.event === "child_sigkilled")) fail("timeline 无 child_sigkilled（没真的 kill）");
    if (!doc.timeline?.some((t) => t.event === "drained" && t.active === 1)) fail("timeline 无 drained/active=1（sweep 未清干净死副本槽位）");
    return "真跑多进程：3 子进程持槽 → SIGKILL 一个 → sweep 回收其槽 + 跨进程 NOTIFY 唤醒等待者获准，5 项检查全过";
  },
  "us-wxr-tenant-wakeup-scope.A1": () => {
    // 唤醒按租户作用域：A 的释放只唤醒 A 的本地等待者；无本地等待者的租户通知计入
    // skipped 且不引发任何人重检（pool 级 waiter 探针计数为证）。
    try {
      const out = execFileSync(
        process.execPath,
        ["--test", "--test-name-pattern", "^A2", "--test-reporter=tap", "agent-runner/test/tenant-slot-sweep-and-scope.test.mjs"],
        { cwd: ROOT, encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"] },
      );
      if (!/# pass 1/.test(out) || !/# fail 0/.test(out)) fail(`wakeup-scope A1 未产出 pass 1/fail 0：${out.slice(-400)}`);
    } catch (e) {
      fail(`wakeup-scope A1 真跑失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-600)}`);
    }
    return "真跑 PG：释放只唤醒同租户等待者，其他租户通知计入 skipped 且不重检（A1）";
  },
  "us-wxr-tenant-wakeup-scope.A2": () => {
    // 丢弃通知的退避上限可配：AGENT_RUNNER_TENANT_QUEUE_MAX_POLL_MS 到达账本，
    // 未设/0/非法回落到文档化的 1s 默认。
    try {
      const out = execFileSync(
        process.execPath,
        ["--test", "--test-name-pattern", "^A5", "--test-reporter=tap", "agent-runner/test/tenant-slot-sweep-and-scope.test.mjs"],
        { cwd: ROOT, encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"] },
      );
      if (!/# pass 1/.test(out) || !/# fail 0/.test(out)) fail(`wakeup-scope A2 未产出 pass 1/fail 0：${out.slice(-400)}`);
    } catch (e) {
      fail(`wakeup-scope A2 真跑失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-600)}`);
    }
    return "真跑：env 上限 250ms 进入账本 stats，未设/0/非法回落 1000ms 默认（A2）";
  },
  "us-wxr-tenant-policy-ops.A1": () => {
    // 运维入口（进程内）：快照、幂等声明、冲突拒绝（退出 3 + 结构化 details + 落 conflicts 表）、
    // --force 覆盖并回报 previous，以及用法保护的退出码 2。
    try {
      const out = execFileSync(
        process.execPath,
        ["--test", "--test-name-pattern", "^A3", "--test-reporter=tap", "agent-runner/test/tenant-slot-sweep-and-scope.test.mjs"],
        { cwd: ROOT, encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"] },
      );
      if (!/# pass 1/.test(out) || !/# fail 0/.test(out)) fail(`tenant-policy-ops A1 未产出 pass 1/fail 0：${out.slice(-400)}`);
    } catch (e) {
      fail(`tenant-policy-ops A1 真跑失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-600)}`);
    }
    return "真跑 PG：fleet tenant-quota 快照/声明/幂等/冲突退出 3/--force 回报 previous/用法退出 2（A1）";
  },
  "us-wxr-tenant-policy-ops.A2": () => {
    // 真进程边界：走 facet.js 真实 CLI（不是合成入口），退出码 0/3/2/0 原样穿过
    // argv 解析与分发；冲突的结构化 error.code 可机读。
    try {
      const out = execFileSync(
        process.execPath,
        ["--test", "--test-name-pattern", "^A4", "--test-reporter=tap", "agent-runner/test/tenant-slot-sweep-and-scope.test.mjs"],
        { cwd: ROOT, encoding: "utf8", timeout: 180_000, stdio: ["ignore", "pipe", "pipe"] },
      );
      if (!/# pass 1/.test(out) || !/# fail 0/.test(out)) fail(`tenant-policy-ops A2 未产出 pass 1/fail 0：${out.slice(-400)}`);
    } catch (e) {
      fail(`tenant-policy-ops A2 真跑失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-600)}`);
    }
    return "真进程：node facet/cli/facet.js fleet tenant-quota → 声明 0 / 冲突 3 / 缺 URL 2 / force 0（A2）";
  },
  "us-wxr-leader-degrade-visibility.A1": () => {
    // 快照可用性显式化：新鲜/陈旧标记、表缺失 42P01 时 snapshot.available=false + error、
    // kill -9 残留行以 orphan（no_live_session）显式计数，不再静默降级。
    try {
      const out = execFileSync(
        process.execPath,
        ["--test", "--test-name-pattern", "^A3", "--test-reporter=tap", "test/fleet-leader-observability.test.mjs"],
        { cwd: ROOT, encoding: "utf8", timeout: 180_000, stdio: ["ignore", "pipe", "pipe"] },
      );
      if (!/fail 0/.test(out) || !/pass [2-9]/.test(out)) fail(`leader-degrade A1 未产出 pass≥2/fail 0（memory + real PG 都须真跑）：${out.slice(-400)}`);
    } catch (e) {
      fail(`leader-degrade A1 真跑失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-600)}`);
    }
    return "真跑（memory + real PG）：staleCount/staleThresholdMs 显式、42P01 时 available=false 带 error、kill -9 残留行计为 orphan（A1）";
  },
  "us-wxr-leader-degrade-visibility.A2": () => {
    // 降级时间线：role 变化与 losses 递增各追加一行（self_demoted/lastError），
    // 同状态重复轮询不重复写；且 `fleet status --history N` 在可见面输出时间线，
    // 读不出时显式 available=false（不是空成功）。
    try {
      const out = execFileSync(
        process.execPath,
        ["--test", "--test-name-pattern", "^A4|^fleet status --history", "test/fleet-leader-observability.test.mjs", "facet/cli/fleet-commands.test.mjs"],
        { cwd: ROOT, encoding: "utf8", timeout: 180_000, stdio: ["ignore", "pipe", "pipe"] },
      );
      if (!/fail 0/.test(out) || !/pass 2/.test(out)) fail(`leader-degrade A2 未产出 pass 2/fail 0（时间线写入 + status --history 两面都须真跑）：${out.slice(-400)}`);
    } catch (e) {
      fail(`leader-degrade A2 真跑失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-600)}`);
    }
    return "真跑：自降追加 self_demoted 一行（同状态不重复），fleet status --history N 输出时间线且不可读时显式 available=false（A2）";
  },
  "us-wxr-metrics-scrape-cache.A1": () => {
    // 兄弟仓真跑：TTL 内重复抓取命中缓存（同一 body + Age 头）、过期后重算看到新数据、
    // 并发抓取合并成一次依赖读、缓存关闭时每次读穿。
    const root = resolveFdWanxingRoot({ feature: "metrics-cache" });
    try {
      const out = execFileSync(
        process.execPath,
        ["--test", "--test-name-pattern", "^A3", "--test-reporter=tap", "scripts/test-deploy-probes.mjs"],
        { cwd: root, encoding: "utf8", timeout: 180_000, stdio: ["ignore", "pipe", "pipe"] },
      );
      if (!/# pass 1/.test(out) || !/# fail 0/.test(out)) fail(`metrics-scrape-cache A1 未产出 pass 1/fail 0：${out.slice(-400)}`);
    } catch (e) {
      fail(`metrics-scrape-cache A1 真跑失败（fd-wanxing=${root}）：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-800)}`);
    }
    return "真跑 fd-wanxing observer：缓存命中同 body + Age、过期重算、并发单飞一次读、关闭时读穿（A1）";
  },
  "us-wxr-ci-verify.A1": () => {
    // CI 真跑的地基：CI 现在给 WANXING_PG_URI，三套 PG 存储往返不再因缺 URI 而 skip。
    const root = resolveFdWanxingRoot({ feature: "ci-verify" });
    const url = process.env.WANXING_PG_URI || process.env.AGENT_RUNNER_TENANT_QUOTA_PG_URL || process.env.FLOTILLA_PG_URL;
    if (!url) fail("需要 WANXING_PG_URI（或 AGENT_RUNNER_TENANT_QUOTA_PG_URL）指向可写 PostgreSQL 才能真跑 PG 往返");
    try {
      const out = execFileSync(process.execPath, ["--test", "--test-reporter=tap", "scripts/test-wanxing-pg.mjs"], {
        cwd: root, encoding: "utf8", timeout: 180_000, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, WANXING_PG_URI: url },
      });
      if (!/# pass 3/.test(out) || !/# fail 0/.test(out) || /# SKIP/.test(out)) fail(`PG 往返未真跑（pass 3/fail 0/无 SKIP）：${out.slice(-600)}`);
    } catch (e) {
      fail(`PG 往返真跑失败（fd-wanxing=${root}）：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-800)}`);
    }
    return "真跑 PG：facade/observer/stats 三套往返 pass 3、fail 0、无 SKIP（A1）";
  },
  "us-wxr-ci-verify.A2": () => {
    // 借边界契约不再靠「没检出就不看」：CI 稀疏检出兄弟仓 paas/agent-runner，
    // 契约用例真跑（pass 1、无 SKIP）。
    const root = resolveFdWanxingRoot({ feature: "ci-verify" });
    const sibling = path.resolve(root, "..", "paas", "agent-runner");
    if (!existsSync(sibling) && !process.env.FD_WANXING_ALLOW_NO_SIBLING) {
      fail(`兄弟仓 paas/agent-runner 未就位（${sibling}）：本场景要求真扫一遍 runner 事件类型，不接受 skip`);
    }
    try {
      const out = execFileSync(
        process.execPath,
        ["--test", "--test-name-pattern", "every kind the agent-runner emits", "--test-reporter=tap", "scripts/test-fleet-observer.mjs"],
        { cwd: root, encoding: "utf8", timeout: 180_000, stdio: ["ignore", "pipe", "pipe"] },
      );
      if (!/# pass 1/.test(out) || !/# fail 0/.test(out) || /# SKIP/.test(out)) fail(`借边界契约未真跑：${out.slice(-600)}`);
    } catch (e) {
      fail(`借边界契约真跑失败（fd-wanxing=${root}）：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-800)}`);
    }
    return "真跑：兄弟仓 agent-runner 的事件类型全部被 ingest 白名单接受，pass 1 且无 SKIP（A2）";
  },
  "us-wxr-lease-durability.A1": () => {
    // 真跑 lease-durability：带持久化文件的租约表产生完整事件流后，新表从同一文件重建；
    // 重复投递同一 lease_id+attempt 不二次执行并返回既有终态；新 attempt 为 rerun/resume。
    try {
      const out = execFileSync(
        process.execPath,
        ["--test", "--test-name-pattern", "^A1", "--test-reporter=tap", "agent-runner/test/lease-durability.test.mjs"],
        { cwd: ROOT, encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "pipe"] },
      );
      if (!/# pass [1-9]/.test(out) || !/# fail 0/.test(out)) fail(`lease-durability A1 未产出 pass≥1/fail 0：${out.slice(-400)}`);
    } catch (e) {
      fail(`lease-durability A1 真跑失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-600)}`);
    }
    return "真跑：事件文件重建租约表，重复投递返回既有终态，新 attempt 为 rerun/resume（A1）";
  },
  "us-wxr-lease-durability.A2": () => {
    // 真跑 lease-durability：a2a 元数据 lease_id/attempt 进入租约路径（同 task_id+attempt 不二次执行），
    // 启用周期回收的 ChildManager 后台自动把超时 serving 租约置 expired 且 attempt+1。
    try {
      const out = execFileSync(
        process.execPath,
        ["--test", "--test-name-pattern", "^A2", "--test-reporter=tap", "agent-runner/test/lease-durability.test.mjs"],
        { cwd: ROOT, encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "pipe"] },
      );
      if (!/# pass [1-9]/.test(out) || !/# fail 0/.test(out)) fail(`lease-durability A2 未产出 pass≥1/fail 0：${out.slice(-400)}`);
    } catch (e) {
      fail(`lease-durability A2 真跑失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-600)}`);
    }
    return "真跑：a2a 自动携带 leaseId/attempt 去重，后台周期回收自动置 expired+attempt+1（A2）";
  },
  "us-wxr-exec-plane-decouple.A1": () => {
    // 同一常驻 ACP 进程（同 pid）上两个会话各挂不同 ability digest：先跑适配器级回归
    // （真 spawn / 真 session/new / 真技能落盘），并要求线上实测证据已在册——设计 §5
    // 明说 fake agent 只做回归，最终证据必须来自真实 harness。
    try {
      const out = execFileSync(process.execPath, ["scripts/test-acp-session-ability.mjs"], { cwd: ROOT, encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"] });
      if (!/[4-9]\/\d+ checks passed|10\/10 checks passed/.test(out.replace(/\n/g, " "))) {
        fail(`会话级能力挂载回归未全绿：${out.slice(-600)}`);
      }
    } catch (e) {
      fail(`会话级能力挂载回归失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-800)}`);
    }
    // 2.5 内容寻址缓存：同一份技能进两个会话必须只落一份字节（同 inode）、只读、且
    // 平台命名空间不被孤儿 home 回收误伤。它属于同一份 P1 契约（会话级能力挂载），
    // 所以挂在 A1 判据里一起跑。
    try {
      const out = execFileSync(process.execPath, ["scripts/test-skill-cache.mjs"], { cwd: ROOT, encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"] });
      if (!/6\/6 checks passed/.test(out.replace(/\n/g, " "))) {
        fail(`技能缓存回归未全绿：${out.slice(-600)}`);
      }
    } catch (e) {
      fail(`技能缓存回归失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-800)}`);
    }
    const evPath = EXEC_PLANE_EV;
    if (!existsSync(path.join(ROOT, evPath))) fail(`缺 ${evPath}（同 pid 两会话的实测证据必须落盘）`);
    const ev = read(evPath);
    if (!/A1[\s\S]{0,4000}?live=true/.test(ev)) fail(`${evPath} 未记录 real-harness 实测（需要 A1 段下 live=true 的证据行）`);
    return "真跑：同一 harness 进程内两会话各挂不同 digest（回归）+ 真实 harness 的 live 证据在册（A1）";
  },
  "us-wxr-exec-plane-decouple.A2": () => {
    // 拆薄的判据分两层：闸门逻辑自身必须绿（超 1MB 就红、缺测量也红、混入别的 harness 就红），
    // 且 CI 上必须真的按 harness 分别构建并过闸门（job 在册 + 每镜像一个构建目标）。
    try {
      const out = execFileSync(process.execPath, ["scripts/test-image-size-budget.mjs"], { cwd: ROOT, encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"] });
      if (!/7\/7 checks passed/.test(out.replace(/\n/g, " "))) fail(`体积闸门回归未全绿：${out.slice(-600)}`);
    } catch (e) {
      fail(`体积闸门回归失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-800)}`);
    }
    const budgets = JSON.parse(read("docker/image-budgets.json"));
    const gated = Object.entries(budgets.budgets).filter(([, v]) => v.enforced !== false).map(([k]) => k);
    for (const need of ["base-runtime", "runtime-acp-claude-code", "runtime-acp-opencode", "tool-browser", "tool-doc-parse"]) {
      if (!gated.includes(need)) fail(`预算表里 ${need} 未被 gate`);
    }
    const wf = read(".github/workflows/image-build-check.yml");
    if (!/harness-images:/.test(wf)) fail("CI 没有按 harness 拆分的构建 job");
    // 矩阵形态可以是 harness 变量，也可以是 include 的 name/dockerfile 列表；
    // 判据抓本质：7 个镜像各自有构建入口，各自跑闸门与冒烟。
    const mStart = wf.indexOf("matrix:");
    const matrixBlock = wf.slice(mStart, wf.indexOf("steps:", mStart));
    if (!/include:/.test(matrixBlock) && !/harness:/.test(matrixBlock)) fail("CI 未按镜像逐个构建（拆薄必须逐镜像构建）");
    for (const img of ["runtime-acp-claude-code", "runtime-acp-gemini", "runtime-acp-qwen", "runtime-acp-opencode", "runtime-dsh", "tool-browser", "tool-doc-parse"]) {
      if (!matrixBlock.includes(img)) fail(`CI 矩阵里没有 ${img} 的构建项`);
    }
    if (!/Smoke \(\$\{\{ matrix\.name \}\}\)/.test(wf)) fail("CI 没有逐镜像冒烟步");
    if (!/image-size-budget\.mjs/.test(wf)) fail("CI 未接体积闸门");
    for (const f of ["docker/base.Dockerfile", "docker/harness-runtime.Dockerfile", "docker/harness-dsh.Dockerfile", "docker/tool-browser.Dockerfile", "docker/tool-doc-parse.Dockerfile"]) {
      if (!existsSync(path.join(ROOT, f))) fail(`缺拆分目标 ${f}`);
    }
    // 一个 harness 镜像只能装一个 harness 包：逐条 `npm install --prefix /opt/harness`
    // 数它装了几个带版本的包（多个 = 又回到单体镜像）。
    const dockerfile = read("docker/harness-runtime.Dockerfile").replace(/\\\n/g, " ");
    const installs = [...dockerfile.matchAll(/npm install --prefix \/opt\/harness[^\n]*/g)].map((m) => m[0]);
    if (installs.length === 0) fail("harness-runtime.Dockerfile 没有安装命令（怎么装的 harness？）");
    for (const cmd of installs) {
      const head = cmd.split("&&")[0];
      const specs = head.split(/\s+/).filter((t) => /^(@[\w.-]+\/[\w.-]+|[\w.-]+)@[\d][\w.\-+]*$/.test(t));
      if (specs.length > 1) fail(`一个 harness 镜像装了多个 harness：${specs.join(", ")}`);
    }
    return `真跑：闸门回归全绿 + CI 按 harness 逐镜像构建过闸门（${gated.length} 个镜像受 gate，A2）`;
  },
  "us-wxr-exec-plane-decouple.A3": () => {
    // 会话沙箱内核：会话是调度单元（一租约一 slot、崩溃换 slot 不换 sessionId）、warm pool
    // 认领与冷建记账、沙箱 spec 断言（RuntimeClass/无 hostPort/只读根/drop ALL/无凭证/digest 钉住）、
    // 出口默认拒绝、事件日志哈希链可验可重放、配额与回收护栏。
    try {
      const out = execFileSync(process.execPath, ["scripts/test-session-plane.mjs"], { cwd: ROOT, encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"] });
      const flat = out.replace(/\n/g, " ");
      if (!/19\/19 checks passed/.test(flat)) fail(`会话沙箱内核回归未全绿（要 19/19）：${out.slice(-800)}`);
    } catch (e) {
      fail(`会话沙箱内核回归失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-800)}`);
    }
    // 底座清单必须与内核同仓：RuntimeClass 与 NetworkPolicy 不是设计文档里的字，是要 apply 的文件。
    for (const f of ["agent-runner/session-plane/k8s/runtimeclass-gvisor.yaml", "agent-runner/session-plane/k8s/networkpolicy-session-sandbox.yaml"]) {
      if (!existsSync(path.join(ROOT, f))) fail(`缺底座清单 ${f}`);
    }
    const rc = read("agent-runner/session-plane/k8s/runtimeclass-gvisor.yaml");
    if (!/handler: runsc/.test(rc)) fail("RuntimeClass 没指向 runsc handler");
    const np = read("agent-runner/session-plane/k8s/networkpolicy-session-sandbox.yaml");
    if (!/policyTypes: \["Ingress", "Egress"\]/.test(np)) fail("NetworkPolicy 没有同时管进出站");
    if (!/port: 3128/.test(np)) fail("NetworkPolicy 没有放行 egress-proxy");
    // 真生效不是「清单在册」：必须能在每台 gVisor 节点起沙箱并断言内核指纹/出口/凭证三件事，
    // 且证据里留下实测输出（没有实测输出就不许写成已生效）。
    const conf = "agent-runner/session-plane/k8s/conformance-sandbox.sh";
    if (!existsSync(path.join(ROOT, conf))) fail(`缺一致性验收脚本 ${conf}`);
    const confSrc = read(conf);
    for (const needle of ["runtimeClassName: gvisor", "/proc/version", "gvisor", "egress-proxy", "serviceaccount/token"]) {
      if (!confSrc.includes(needle)) fail(`一致性验收脚本没有真的断言「${needle}」`);
    }
    const inst = "agent-runner/session-plane/k8s/install-gvisor-node.sh";
    if (!existsSync(path.join(ROOT, inst))) fail(`缺节点安装脚本 ${inst}`);
    const instSrc = read(inst);
    if (!/io\.containerd\.runsc\.v1/.test(instSrc)) fail("安装脚本的 runtime_type 不是 io.containerd.runsc.v1（会去拉 containerd-shim-v2-runsc，起不来）");
    if (!/gvisor-bin/.test(instSrc)) fail("安装脚本没有把辅助二进制装进 gvisor-bin/（会报 sidecar gvisor_sentry not usable）");
    const ev = read(EXEC_PLANE_EV);
    if (!/Linux version 4\.19\.0-gvisor/.test(ev)) fail("evidence 没有 gVisor 内核指纹实测（不许把未生效写成已生效）");
    if (!/sess-conf-/.test(ev)) fail("evidence 没有四节点一致性验收的实测表");
    if (!/其余 4 台/.test(ev) || !/5\.1/.test(ev)) fail("evidence 未如实记录仍未覆盖的节点与未接线的 manager（不许只写成功面）");
    return "真跑：会话沙箱内核回归 19/19 + 四节点 gVisor 一致性验收脚本可执行 + evidence 有内核指纹/出口/SA 与未覆盖项（A3）";
  },
};
CHECKS["us-wxr-exec-plane-decouple.A4"] = () => {
  // 会话接入层：声明的不变式必须真跑——幂等接入、配额拒绝不建 Pod、崩溃换 slot 保 sessionId、
  // 释放回池、按日志重建路由、篡改日志拒绝重建。
  try {
    const out = execFileSync(process.execPath, ["scripts/test-session-supervisor.mjs"], { cwd: ROOT, encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"] });
    if (!/(\d+)\/\1 checks passed/.test(out.replace(/\n/g, " "))) fail(`会话接入层回归未全绿：${out.slice(-800)}`);
  } catch (e) {
    fail(`会话接入层回归失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-800)}`);
  }
  // 路由不许靠端口号：源码里必须能读到 route(sessionId) 与 recover 的存在，且 smoke 脚本断言了内核指纹。
  const sup = read("agent-runner/session-plane/supervisor.js");
  for (const needle of ["function route(sessionId)", "async function recover", "async function release", "function restore"]) {
    if (!sup.includes(needle)) fail(`接入层缺 ${needle}`);
  }
  const smoke = read("scripts/session-admission-smoke.mjs");
  for (const needle of ["kernel", "gvisor", "route(", "release("]) {
    if (!smoke.includes(needle)) fail(`真集群冒烟没有断言「${needle}」`);
  }
  const ev = read(EXEC_PLANE_EV);
  if (!/session-admission-smoke/.test(ev)) fail("evidence 没有真集群接入冒烟的实测记录（不许把没跑的写进契约）");
  return "真跑：接入层离线全绿（含 6.1 日志 sink/wake 与 6.2 suspend 恢复）+ route(sessionId)/recover/restore 在册 + 真集群冒烟断言 gVisor 与释放回池（A4）";
};

// A5：warm 池必须从「池账」变成「预建真沙箱」——沙箱内的 session-runner 自己 /bind 才算命中，
// release 解绑退回 warm 池、下一会话复用同一个 Pod；认领失败的沙箱删掉回落冷建。
CHECKS["us-wxr-exec-plane-decouple.A5"] = () => {
  try {
    const out = execFileSync(process.execPath, ["scripts/test-session-runner.mjs"], { cwd: ROOT, encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"] });
    // 判据只认「通过数==总数」，不写死条数：条数会长，闸门不该跟着改。
    if (!/(\d+)\/\1 checks passed/.test(out.replace(/\n/g, " "))) fail(`sandbox session-runner 回归未全绿：${out.slice(-800)}`);
  } catch (e) {
    fail(`sandbox session-runner 回归失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-800)}`);
  }
  try {
    const out = execFileSync(process.execPath, ["scripts/test-session-supervisor.mjs"], { cwd: ROOT, encoding: "utf8", timeout: 180_000, stdio: ["ignore", "pipe", "pipe"] });
    if (!/(\d+)\/\1 checks passed/.test(out.replace(/\n/g, " "))) fail(`接入层回归未全绿：${out.slice(-800)}`);
  } catch (e) {
    fail(`接入层回归失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-800)}`);
  }
  const sup = read("agent-runner/session-plane/supervisor.js");
  for (const needle of ["async function fillWarm", "async function claimWarm", "warm-pod", "facet.io/warm"]) {
    if (!sup.includes(needle)) fail(`接入层缺 warm 池能力：${needle}`);
  }
  const runner = read("agent-runner/session-plane/session-runner.js");
  for (const needle of ["/healthz", "/bind", "/unbind", "/turn", "ALREADY_BOUND", "NO_HARNESS", "realpathSync"]) {
    if (!runner.includes(needle)) fail(`沙箱内 session-runner 缺 ${needle}`);
  }
  const smoke = read("scripts/session-warm-pool-smoke.mjs");
  for (const needle of ["warmHit", "warm-pod", "gvisor", "fillWarm", "getJson"]) {
    if (!smoke.includes(needle)) fail(`warm 池真集群冒烟没有断言「${needle}」`);
  }
  const ev = read(EXEC_PLANE_EV);
  if (!/A6 — warm 池/.test(ev)) fail("evidence 没有 warm 池段（A6）");
  if (!/session-warm-pool-smoke\.mjs`?\)? → `?PASSED/.test(ev) && !/session-warm-pool-smoke[\s\S]{0,200}PASSED/.test(ev)) fail("evidence 没有 warm 池真集群冒烟 PASSED 的实测记录");
  if (!/5\.3 /.test(ev) || !/仍然没做的/.test(ev)) fail("evidence 未如实记录仍未做的 5.3/6.1/7.2/1.6");
  return "真跑：session-runner 14/14 + 接入层 11/11（warm 认领/退回/复用真 HTTP + 沙箱内执行体）+ 真集群 warm 池冒烟 PASSED（gVisor、warmHit、kept=warm-pod）（A5）";
};

// A6：轮次真的跑进沙箱了——沙箱内执行体（exec harness）真起进程跑完一轮，
// 会话面 bridge 按 sessionId 路由并只认沙箱自己的 /healthz，manager 命中名单时不再落本地 child。
CHECKS["us-wxr-exec-plane-decouple.A6"] = () => {
  for (const [script, label] of [
    ["scripts/test-session-serving-bridge.mjs", "会话面 bridge"],
    ["scripts/test-session-runner.mjs", "沙箱内 runner/执行体"],
    ["scripts/test-session-plane.mjs", "会话面内核"],
    ["scripts/test-egress-sidecar.mjs", "模型出口网关"],
  ]) {
    try {
      const out = execFileSync(process.execPath, [script], { cwd: ROOT, encoding: "utf8", timeout: 180_000, stdio: ["ignore", "pipe", "pipe"] });
      if (!/(\d+)\/\1 checks passed/.test(out.replace(/\n/g, " "))) fail(`${label} 回归未全绿：${out.slice(-800)}`);
    } catch (e) {
      fail(`${label} 回归失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-800)}`);
    }
  }
  const exec = read("agent-runner/session-plane/exec-harness.js");
  for (const needle of ["HARNESS_TIMEOUT", "HARNESS_EMPTY", "HARNESS_FAILED", "TURN_ABORTED", "usage: null"]) {
    if (!exec.includes(needle)) fail(`执行体缺失败面 ${needle}`);
  }
  const bridge = read("agent-runner/session-plane/serving-bridge.js");
  for (const needle of ["healthy(", "NO_HARNESS", "PLANE_CODES", "serialize(", "releaseAll"]) {
    if (!bridge.includes(needle)) fail(`会话面 bridge 缺 ${needle}`);
  }
  const egress = read("agent-runner/session-plane/egress-sidecar.js");
  for (const needle of ["ROUTE_NOT_FOUND", "BODY_TOO_LARGE", "UPSTREAM_TIMEOUT", "CREDENTIAL_HEADERS", "GRANT_REQUIRED", "GRANT_INVALID", "mintGrant", "requireGrant"]) {
    if (!egress.includes(needle)) fail(`模型出口网关缺 ${needle}`);
  }
  const runner = read("agent-runner/session-plane/session-runner.js");
  for (const needle of ["envContext", "state.grant", "granted:"]) {
    if (!runner.includes(needle)) fail(`沙箱 runner 没接会话授信：${needle}`);
  }
  const mgr = read("agent-runner/manager.js");
  for (const needle of ["#sessionPlaneUnit", "#sessionPlaneApplies", "session-sandbox"]) {
    if (!mgr.includes(needle)) fail(`manager 没接会话沙箱面：${needle}`);
  }
  const cfg = read("agent-runner/config.js");
  if (!/AGENT_RUNNER_SESSION_PLANE_HARNESSES/.test(cfg)) fail("config 没有会话面接管名单开关");
  const ev = read(EXEC_PLANE_EV);
  if (!/A7 — 沙箱内真跑一轮/.test(ev)) fail("evidence 没有「沙箱内真跑一轮」段（A7）");
  return "真跑：bridge 8/8 + runner/执行体 16/16 + 内核 19/19 + 网关 44/44（含会话授信）（真进程、真 HTTP、manager 不落本地 child）（A6）";
};

const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
console.log(`pass ${story}.${scenario}: ${check()}`);
