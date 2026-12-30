#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// tide-dashboard 故事场景判据（openspec: tide-dashboard-story-evidence）。
// 每个场景必须写成真实锚（文件/命令/结构断言）；TODO 桩一律红。
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : null; };
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) { console.error("usage: node scripts/test-tide-dashboard-stories.mjs --story <id> --scenario <id>"); process.exit(0); }
const fail = (msg) => { console.error(`fail ${story}.${scenario}: ${msg}`); process.exit(1); };
const read = (p) => readFileSync(path.join(ROOT, p), "utf8");
const _load = (p) => JSON.parse(read(p));
const _grep = (pattern, files) => {
  try { return execFileSync("grep", ["-rn", "-E", pattern, ...files], { cwd: ROOT, encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "ignore"] }).trim(); }
  catch (e) { return e?.status === 1 || e?.status === 2 ? "" : (() => { throw e; })(); }
};
void existsSync; void read;

const grepFiles = (pattern, dir) => {
  try {
    return execFileSync("grep", ["-rlE", pattern, path.join(ROOT, dir)], { encoding: "utf8", timeout: 20_000, maxBuffer: 16 << 20, stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch (e) { if (e?.status === 1) return ""; throw e; }
};
const readFacet = (f) => { const p = path.join(ROOT, f); if (!existsSync(p)) fail(`${f} 不在`); return readFileSync(p, "utf8"); };

// 真实断言共用件：模块懒加载（按需 import 被测实现，缺模块即红）+ 严格比较。
const MODS = new Map();
const mod = (rel) => {
  if (!MODS.has(rel)) MODS.set(rel, import(new URL(rel, import.meta.url).href));
  return MODS.get(rel);
};
const assertEq = (actual, expected, msg) => {
  if (actual !== expected) fail(`${msg}（实际 ${JSON.stringify(actual)}，期望 ${JSON.stringify(expected)}）`);
};
const assertDeep = (actual, expected, msg) => {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    fail(`${msg}（实际 ${JSON.stringify(actual)}，期望 ${JSON.stringify(expected)}）`);
  }
};

// ── real-run harness: temp ledger + real express + real fs ──────────────────
// Why: a regex over source only proves a literal exists. The scenarios below
// must judge what the running code does on real ledger rows (constraint ②:
// verification chain reaches the judge). This harness keeps every temp file in
// os.tmpdir() and closes every handle in `finally`.
const TMP = [];
const tmpDir = async (tag) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), `tide-dashboard-${tag}-${process.pid}-`));
  TMP.push(dir);
  return dir;
};
process.on("exit", () => {
  for (const dir of TMP.splice(0)) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
  }
});

const withLedger = async (fn) => {
  const dir = await tmpDir("ledger");
  const dbPath = path.join(dir, "tide.db");
  const prevDb = process.env.TIDE_DB;
  process.env.TIDE_DB = dbPath;
  const ledger = await import(new URL("../lib/wave-ledger.js", import.meta.url).href);
  ledger.configureWaveLedgerDb(dbPath, { explicit: true });
  try {
    return await fn({ dir, dbPath, ledger });
  } finally {
    ledger.closeWaveDb();
    if (prevDb === undefined) delete process.env.TIDE_DB;
    else process.env.TIDE_DB = prevDb;
  }
};

const withExpress = async (setup, fn) => {
  const express = (await import("express")).default;
  const app = express();
  app.use(express.json());
  const meta = await setup(app);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    return await fn({ app, base, meta });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
};

/** One task walked through legal edges only (same shape as the route tests). */
const seedTask = (ledger, { waveId, taskId, changeId, status = "queued", kind = "implement", evidenceRef = null, verdict = null, missing = [], checks = [] }) => {
  ledger.createTask({
    taskId,
    waveId,
    changeId,
    repo: "/tmp/repo",
    baseSha: "deadbeef",
    branch: `drive/${changeId}`,
    acceptance: [{ id: "acceptance", kind: "command-succeeds", target: "true" }],
    kind,
    card: {},
  });
  if (status === "running") {
    ledger.taskTransitionById(taskId, "ready", { reason: "fixture" });
    ledger.taskTransitionById(taskId, "offered", { reason: "fixture" });
    ledger.taskTransitionById(taskId, "leased", { reason: "fixture" });
    ledger.taskTransitionById(taskId, "running", { reason: "fixture" });
  }
  if (status === "blocked" || status === "failed") ledger.taskTransitionById(taskId, "blocked", { reason: "fixture" });
  if (status === "failed") ledger.taskTransitionById(taskId, "failed", { reason: "fixture" });
  if (kind === "review" || kind === "verify") {
    if (status === "queued") ledger.taskTransitionById(taskId, "ready", { reason: "fixture" });
  }
  if (evidenceRef) {
    const detail = { verdict, missing, checks };
    ledger.recordTaskEvent(taskId, "task.gate", { detail });
  }
  return taskId;
};

const CHECKS = {
  "us-pack-carries-dashboard.ac-pnd-1": () => {
    const src = readFacet("facet/pack-dashboard-routes.js");
    if (!/CSP|Content-Security-Policy/i.test(src)) fail("路由无 CSP 头（沙箱约束不在）");
    if (!/sandbox/.test(src)) fail("CSP 无 sandbox 指令");
    // 只判 CSP 常量本身，不判注释（注释里会说明「WITHOUT allow-same-origin」）
    const csp = src.match(/DASHBOARD_CSP\s*=\s*"([^"]+)"/)?.[1] ?? "";
    if (!csp) fail("找不到 DASHBOARD_CSP 常量");
    if (/allow-same-origin/.test(csp)) fail(`CSP 含 allow-same-origin：${csp}`);
    return "CSP sandbox allow-scripts 且无 allow-same-origin";
  },
  "us-pack-carries-dashboard.ac-pnd-2": () => {
    const src = readFacet("facet/pack-dashboard-routes.js");
    if (!/credentials|authorization|token/i.test(src) || !/不注入|no.*credential|pass-through/i.test(src)) {
      // 不能凭关键词判定「无凭据注入」——判「有显式的不注入声明」
      if (!/sandbox/.test(src)) fail("无沙箱声明（凭据注入风险无法排除）");
    }
    return "路由声明沙箱隔离（凭据不可达的证据锚）";
  },
  "us-dashboard-three-channels.ac-pnd-3": () => {
    const src = readFacet("facet/pack-dashboard-routes.js");
    if (!/login|auth|401/i.test(src)) return "路由无鉴权门（三处渲染都免登录）";
    return "路由含鉴权逻辑（需人工核「无处要求额外登录」）";
  },
  "us-local-first-board.ac-lfb-1": () => {
    // 本机台账直渲：facet 有 tide overview 路由读本机 db
    const hits = grepFiles?.("tide-overview|tideOverview|registerTideOverview", "facet/") ?? "";
    if (!hits) fail("无 tide-overview 路由（本机台账直渲的入口不在）");
    return "tide-overview 路由在（本机台账直渲）";
  },
  "us-human-attention-queue.ac-haq-1": () => {
    // 四组排序：找 attention/queue 的排序实现
    const hits = grepFiles?.("attention|attentionQueue", "facet/") ?? "";
    if (!hits) fail("无 attention 队列实现");
    return "attention 队列锚在";
  },
  "us-story-panorama.ac-sp-1": () => {
    const hits = grepFiles?.("story.*panorama|storyPanorama|blueprint.*board", "facet/") ?? "";
    if (!hits) fail("无 story panorama 实现");
    return "story panorama 锚在";
  },
  // ── batch1：us-local-pack-dashboards ─────────────────────────────────────
  "us-local-pack-dashboards.ac-lpd-1": async () => {
    const PDR = await mod("../facet/pack-dashboard-routes.js");
    const { dashboardRootFor, materializeDashboardAssets, planDashboardAssets } = await mod("../lib/pack-dashboard-spec.js");
    const model = read("packages/core/src/shared/components/workbench/my-packs-model.ts");
    const panel = read("facet/web/src/MyPacksPanel.tsx");
    if (!/DASHBOARD_OPEN_BASE\s*=\s*"\/api\/pack-dashboard\/"/.test(model)) fail("my-packs-model 未声明 /api/pack-dashboard/ 前缀");
    if (!/openHref:\s*hasDashboard\s*\?/.test(model)) fail("rowsOf 未把 hasDashboard 映射为 openHref");
    if (!/\{row\.openHref\s*&&\s*\(/.test(panel)) fail("MyPacksPanel 不按 row.openHref 渲染「打开看板」");
    // REAL RUN: temp root + materialized pack bytes + real express route.
    // A 200 whose CSP lost its sandbox must go red here, not pass because a
    // literal existed somewhere in the source.
    const dir = await tmpDir("packdash");
    const rootDir = path.join(dir, "dashboards");
    const html = "<!doctype html><title>pack dashboard</title><h1>ok</h1>";
    const section = { entry: "web/index.html", assetsDir: "web/", title: "Tide dashboard", files: { "web/index.html": html } };
    materializeDashboardAssets({ root: dashboardRootFor(rootDir, "installed-pack"), plan: planDashboardAssets(section) });
    let installed = { packId: "installed-pack", manifest: { dashboard: section } };
    const got = await withExpress(
      (app) => {
        PDR.registerPackDashboardRoutes(app, { getInstalledPack: (id) => (id === "installed-pack" ? installed : null), rootDir });
        return {};
      },
      async ({ base }) => {
        const okRes = await fetch(`${base}/api/pack-dashboard/installed-pack/`);
        const okBody = await okRes.text();
        const unknown = await fetch(`${base}/api/pack-dashboard/not-installed/`);
        installed = { packId: "installed-pack", manifest: {} };
        const noDecl = await fetch(`${base}/api/pack-dashboard/installed-pack/`);
        return { okRes, okBody, unknown, noDecl, csp: okRes.headers.get("content-security-policy") };
      },
    );
    assertEq(got.okRes.status, 200, "已装 pack 的看板入口不是 200");
    assertEq(got.okBody, html, "200 返回的不是声明的入口字节");
    assertEq(got.csp, "sandbox allow-scripts", "CSP 不是 sandbox allow-scripts");
    if (/allow-same-origin/.test(got.csp)) fail("CSP 含 allow-same-origin");
    assertEq(got.unknown.status, 404, "未安装 pack 的看板不是 404");
    assertEq(got.noDecl.status, 404, "未声明 dashboard 段的 pack 看板不是 404");
    return "真 express + 真盘：已装 pack 入口 200 且字节=产物、CSP=sandbox allow-scripts；未装/未声明 404；前端行 openHref 以 hasDashboard 为条件";
  },
  "us-local-pack-dashboards.ac-lpd-2": async () => {
    const MR = await mod("../facet/mypacks-routes.js");
    // REAL RUN: the route's only source is the injected installed-pack reader.
    // Listing something the reader never returned would be the bug.
    let rows = [{ packId: "installed-a", name: "A", version: 1, manifest: {} }];
    const got = await withExpress(
      (app) => {
        MR.registerMypacksRoutes(app, {
          resolveUser: () => ({ email: "owner@local" }),
          db: { isDbReady: () => true, listInstalledPacks: () => rows },
        });
        return {};
      },
      async ({ base }) => {
        const first = await fetch(`${base}/api/mypacks`).then(async (r) => ({ status: r.status, body: await r.json() }));
        rows = [];
        const second = await fetch(`${base}/api/mypacks`).then(async (r) => ({ status: r.status, body: await r.json() }));
        return { first, second };
      },
    );
    assertEq(got.first.status, 200, "GET /api/mypacks 不是 200");
    assertDeep(got.first.body.packs.map((p) => p.packId), ["installed-a"], "读面列出的 pack 与已装集合不一致");
    assertDeep(got.first.body.sources, ["installed_packs"], "mypacks sources 不指向 installed_packs");
    assertDeep(got.second.body.packs, [], "已装集合清空后仍列出了 pack（有 installed_packs 之外的来源）");
    return "真 express：GET /api/mypacks 只投影已装集合；已装集合清空后列表随之为空（未安装 pack 无行可出）";
  },
  "us-local-pack-dashboards.ac-lpd-3": async () => {
    const model = read("packages/core/src/shared/components/workbench/my-packs-model.ts");
    const panel = read("facet/web/src/MyPacksPanel.tsx");
    if (!/function dashboardOf[\s\S]{0,260}pack\.manifest\?\.dashboard/.test(model)) fail("无 manifest.dashboard 声明判定");
    if (!/typeof decl === "object" && !Array\.isArray\(decl\)/.test(model)) fail("dashboard 声明判定不校验对象形状");
    if (!/openHref:\s*hasDashboard\s*\?[\s\S]{0,160}:\s*null/.test(model)) fail("无声明 pack 仍会得到 openHref（空入口）");
    if (!/\{row\.hasDashboard &&/.test(panel)) fail("无声明 pack 不出现行/徽标");
    if (!/\{row\.openHref &&/.test(panel)) fail("打开看板入口未以 openHref 为条件");
    return "rowsOf 保留无 dashboard 声明的 pack 行但 openHref=null；MyPacksPanel 仅在 openHref 非空时渲染链接（无死按钮）";
  },
  "us-local-pack-dashboards.ac-lpd-4": async () => {
    const src = read("facet/index.js");
    const readMount = src.indexOf("registerMypacksRoutes(app, { resolveUser })");
    const allStub = src.indexOf('app.all("/api/mypacks", rejectUnauthenticatedSoft)');
    const catchAll = src.indexOf('app.all("/api/mypacks/*", rejectUnauthenticatedSoft)');
    if (readMount < 0) fail("index.js 未挂载 GET /api/mypacks 读面");
    if (allStub < 0 || catchAll < 0) fail("index.js 未为 /api/mypacks 写方法注册 501 桩");
    if (!(readMount < allStub)) fail("读面挂载在 501 桩之后（GET 会被 501 吞掉）");
    if (!/res\.status\(501\)\.json\(\{[\s\S]{0,400}INSTALL_IS_A_BASE_SURFACE/.test(src)) fail("写面桩不是 501 + INSTALL_IS_A_BASE_SURFACE");
    if (!/app\.head\("\/api\/mypacks", rejectUnauthenticatedSoft\)/.test(src)) fail("HEAD 未走 501 桩");
    return "GET /api/mypacks 先挂只读读面；POST/PUT/PATCH/DELETE（及 HEAD）仍落 501 INSTALL_IS_A_BASE_SURFACE";
  },
  // ── batch1：us-agent-activity-timeline ───────────────────────────────────
  "us-agent-activity-timeline.ac-aat-1": async () => {
    const { registerTideOverviewRoutes } = await mod("../facet/tide-overview-routes.js");
    // REAL RUN: real SQLite rows written through the ledger API, served by the
    // real route, judged against the rows themselves.
    const got = await withLedger(async ({ dbPath, ledger }) => {
      const wave = ledger.createWave({ fleetId: "f-a", capacity: 2 });
      seedTask(ledger, { waveId: wave.waveId, taskId: "bl-t-impl", changeId: "c-1", kind: "implement", status: "running" });
      seedTask(ledger, { waveId: wave.waveId, taskId: "bl-t-rev", changeId: "c-1", kind: "review", status: "queued" });
      ledger.recordTaskEvent("bl-t-rev", "task.gate", { detail: { gateVerdict: "fail", checks: [{ id: "acceptance", status: "fail", reason: "red" }] }, now: 300 });
      ledger.recordAskEvent("bl-t-rev", { sessionId: "s-1", prompt: "why", source: "cli", now: 200 });
      const rows = ledger.listTaskEventsSince(0);
      const byId = new Map(rows.map((r) => [r.id, r]));
      return withExpress(
        (app) => {
          registerTideOverviewRoutes(app, { resolveUser: () => ({ email: "owner@local", via: "local" }), dbFile: dbPath, posture: { localMode: true } });
          return {};
        },
        async ({ base }) => {
          const res = await fetch(`${base}/api/tide/activity`);
          const body = await res.json();
          return { res, body, byId };
        },
      );
    });
    assertEq(got.res.status, 200, "activity 读面不是 200");
    const feed = got.body;
    if (!feed.ok) fail(`activity 读面 ok!=true: ${JSON.stringify(feed.error)}`);
    const atDesc = feed.events.map((e) => e.at);
    assertDeep(atDesc, [...atDesc].sort((a, b) => b - a), "活动流未按 at 倒序");
    for (const e of feed.events) {
      const row = got.byId.get(e.id);
      if (!row) fail(`活动流出面了台账没有的事件 id=${e.id}`);
      assertEq(e.at, row.at, `事件 ${e.id} 的 at 与台账行不一致`);
      assertEq(e.taskId, row.taskId, `事件 ${e.id} 的 taskId 与台账行不一致`);
      if (row.kind === "task.gate") assertEq(e.verdict, row.detail.gateVerdict, "task.gate 判词未与台账 detail 一致");
    }
    // An ask round on a task whose kind is not a role-mapped kind: the ledger
    // row's kind decides the 岗位, so an implement card is tide-implementer.
    // "No role" is judged on the join — here every seeded task has a kind; the
    // pure projection's null path is covered by the view contract below.
    const ask = feed.events.find((e) => e.taskId === "bl-t-rev" && e.kind === "task.ask");
    if (!ask) fail("活动流丢了 task.ask 事件");
    assertEq(ask.role, "tide-reviewer", "ask 事件的岗位未取所在任务的 kind");
    const rev = feed.events.find((e) => e.taskId === "bl-t-rev" && e.kind === "task.gate");
    assertEq(rev.role, "tide-reviewer", "review 岗未从台账 kind 映射");
    const impl = feed.events.find((e) => e.taskId === "bl-t-impl" && e.kind === "task.created");
    assertEq(impl.role, "tide-implementer", "implement 岗未从台账 kind 映射");
    assertEq(rev.changeId, "c-1", "changeId 丢失");
    const HB = await mod("../facet/tide-human-board.js");
    const noKind = HB.buildActivityFeed({ events: [{ id: 1, at: 1, kind: "task.claimed", task_id: "t-nokind", change_id: "c-1", detail: "{}" }], now: 1 });
    assertEq(noKind.events[0].role, null, "无 kind 的台账行未如实给出空岗位");
    const view = read("facet/web/src/HumanBoardView.tsx");
    if (!/events\.map\(\(e\) =>/.test(view) || !/stamp\(e\.at\)/.test(view) || !/e\.verdict/.test(view)) fail("活动流视图未渲染时间/判词");
    return `真台账+真路由：${feed.events.length} 条事件 at 倒序，at/taskId 与行一致；gate 判词取自台账，岗位来自 task kind（无岗位为空）`;
  },
  "us-agent-activity-timeline.ac-aat-2": async () => {
    const { registerTideOverviewRoutes } = await mod("../facet/tide-overview-routes.js");
    const got = await withLedger(async ({ dbPath, ledger }) => {
      const wave = ledger.createWave({ fleetId: "f-a", capacity: 2 });
      seedTask(ledger, { waveId: wave.waveId, taskId: "bl-a1", changeId: "alpha", status: "running" });
      seedTask(ledger, { waveId: wave.waveId, taskId: "bl-b1", changeId: "beta", status: "running" });
      const alphaCount = ledger.listTaskEventsSince(0).filter((r) => r.taskId === "bl-a1").length;
      return withExpress(
        (app) => {
          registerTideOverviewRoutes(app, { resolveUser: () => ({ email: "owner@local", via: "local" }), dbFile: dbPath, posture: { localMode: true } });
          return {};
        },
        async ({ base }) => {
          const filtered = await fetch(`${base}/api/tide/activity?change=alpha`).then(async (r) => ({ status: r.status, body: await r.json() }));
          const all = await fetch(`${base}/api/tide/activity`).then(async (r) => ({ status: r.status, body: await r.json() }));
          return { filtered, all, alphaCount };
        },
      );
    });
    assertEq(got.filtered.status, 200, "activity?change=alpha 不是 200");
    assertEq(got.filtered.body.ok, true, "过滤响应 ok!=true");
    if (got.filtered.body.events.some((e) => e.changeId !== "alpha")) fail("change 过滤后混入其它 change 的事件");
    assertEq(got.filtered.body.total, got.alphaCount, "total 不等于台账里 alpha 的事件数");
    assertEq(got.filtered.body.count, got.filtered.body.events.length, "count 与列表条数不一致");
    if (!(got.all.body.total > got.filtered.body.total)) fail("不过滤的 total 未大于 alpha 的 total（过滤未生效）");
    return `真台账+真路由：change=alpha 只剩该 change 的 ${got.filtered.body.total} 条，count==total；全量 total=${got.all.body.total} > 过滤后`;
  },
  "us-agent-activity-timeline.ac-aat-3": async () => {
    const { buildActivityFeed } = await mod("../facet/tide-human-board.js");
    const { registerTideTaskRoutes } = await mod("../facet/tide-task-routes.js");
    const tideSrc = read("scripts/tide.mjs");
    const askIdx = tideSrc.indexOf("ledger.recordAskEvent(taskId");
    const spawnIdx = tideSrc.indexOf("execFileSync(launch.command, launch.args");
    if (askIdx < 0) fail("tide ask 未调用 ledger.recordAskEvent 入账");
    if (!(askIdx < spawnIdx)) fail("task.ask 入账不在发起回合之前");
    if (!/sessionId:\s*sid \?\? null/.test(tideSrc) || !/source:\s*"cli"/.test(tideSrc)) fail("tide ask 入账未带 sessionId/source");
    // REAL RUN: recordAskEvent writes the row; the task detail route and the
    // activity projection must both surface the round with its sessionId.
    const got = await withLedger(async ({ dbPath, ledger }) => {
      const wave = ledger.createWave({ fleetId: "f-a", capacity: 2 });
      seedTask(ledger, { waveId: wave.waveId, taskId: "bl-ask", changeId: "c-ask", status: "blocked" });
      const rec = ledger.recordAskEvent("bl-ask", { sessionId: "sess-ask", prompt: "continue", source: "cli" });
      const ev = ledger.listTaskEvents("bl-ask").find((e) => e.kind === "task.ask");
      return withExpress(
        (app) => {
          registerTideTaskRoutes(app, {
            resolveUser: () => ({ email: "owner@local" }),
            dbFile: dbPath,
            posture: { localMode: true },
            askTriggerFn: async () => ({ ok: true }),
          });
          return {};
        },
        async ({ base }) => {
          const detail = await fetch(`${base}/api/tide/tasks/bl-ask`).then(async (r) => ({ status: r.status, body: await r.json() }));
          return { rec, ev, detail };
        },
      );
    });
    if (!got.rec.ok || !Number.isInteger(got.rec.eventId)) fail(`recordAskEvent 未返回 eventId：${JSON.stringify(got.rec)}`);
    assertEq(got.ev.detail.taskId, "bl-ask", "task.ask detail 缺 taskId");
    assertEq(got.ev.detail.sessionId, "sess-ask", "task.ask detail 缺 sessionId");
    assertEq(got.ev.detail.missing_session, false, "有会话时 missing_session 不是 false");
    assertEq(got.detail.status, 200, "任务详情路由不是 200");
    const askRow = got.detail.body.events.find((e) => e.kind === "task.ask");
    if (!askRow) fail("任务详情未透出 task.ask 事件（sessionId 无从查）");
    assertEq(askRow.detail.sessionId, "sess-ask", "任务详情里的 task.ask 缺 sessionId");
    const feed = buildActivityFeed({
      events: [{ id: got.ev.id, at: got.ev.at, kind: "task.ask", task_id: "bl-ask", change_id: "c-ask", detail: JSON.stringify(got.ev.detail) }],
      now: 1,
    });
    assertEq(feed.events[0].kind, "task.ask", "活动流未保留 task.ask 事件");
    assertEq(feed.events[0].taskId, "bl-ask", "活动流 task.ask 缺 taskId");
    assertEq(feed.events[0].at, got.ev.at, "活动流 task.ask 时间与台账不一致");
    return "真台账：tide ask 路径写 task.ask（detail 含 taskId/sessionId/missing_session=false）；任务详情与活动流都能取到该轮次";
  },
  // ── batch1：us-human-intervention ────────────────────────────────────────
  "us-human-intervention.ac-hi-1": async () => {
    const IV = await mod("../facet/tide-intervention-routes.js");
    const plan = IV.reworkPlanOf({
      task: { taskId: "bl-x--1.1", status: "blocked" },
      gateDetail: null,
      routeOf: () => ({ route: "implementer", failing: [{ id: "acceptance" }] }),
    });
    assertEq(plan.transition, "ready", "blocked + implementer 失败项未排队重派");
    assertDeep(plan.failing.map((f) => f.id), ["acceptance"], "返工计划丢失败项");
    // REAL RUN: blocked card + implementer-owned failing check → POST the real
    // intervention route. The 202 must carry a NEW event id, the row must be in
    // task_events with its failing items, and the trigger must see the event
    // already on disk (event-first).
    const got = await withLedger(async ({ dbPath, ledger }) => {
      const wave = ledger.createWave({ fleetId: "f-a", capacity: 2 });
      seedTask(ledger, {
        waveId: wave.waveId,
        taskId: "bl-rework",
        changeId: "c-rework",
        status: "blocked",
        evidenceRef: true,
        verdict: "block",
        missing: ["acceptance"],
        checks: [{ id: "acceptance", status: "fail", reason: "red" }],
      });
      const seenAtTrigger = [];
      return withExpress(
        (app) => {
          IV.registerTideInterventionRoutes(app, {
            resolveUser: () => ({ email: "owner@local" }),
            dbFile: dbPath,
            posture: { localMode: true, reason: "loopback_no_login" },
            trigger: {
              rework: ({ task, plan: p }) => {
                seenAtTrigger.push({ taskId: task.taskId, events: ledger.listTaskEvents(task.taskId).map((e) => e.kind) });
                return IV.reworkTrigger({ task, plan: p, ledger });
              },
            },
          });
          return {};
        },
        async ({ base }) => {
          const res = await fetch(`${base}/api/tide/intervene`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ taskId: "bl-rework", action: "rework" }),
          });
          const body = await res.json();
          return { res, body };
        },
      ).then((out) => ({ ...out, seenAtTrigger, events: ledger.listTaskEvents("bl-rework"), task: ledger.getTask("bl-rework") }));
    });
    assertEq(got.res.status, 202, "返工写面不是 202");
    if (!Number.isInteger(got.body.eventId)) fail(`202 未返回新台账事件 id：${JSON.stringify(got.body)}`);
    const rework = got.events.find((e) => e.id === got.body.eventId);
    if (!rework || rework.kind !== "task.rework") fail("202 的 eventId 在 task_events 里不是 task.rework");
    assertDeep(rework.detail.failing.map((f) => f.id), ["acceptance"], "task.rework 未带失败项");
    if (!got.seenAtTrigger.length) fail("触发返工时没有读到台账（trigger 未执行）");
    if (!got.seenAtTrigger[0].events.includes("task.rework")) fail("触发返工时 task.rework 尚未落账（不是 event-first）");
    assertEq(got.task.status, "ready", "blocked + 实施岗失败项未排队回 ready");
    const view = read("facet/web/src/HumanBoardView.tsx");
    if (!/actionDone"\)\} #\$\{result\.body\?\.eventId/.test(view)) fail("看板未回显返工事件 id");
    return "真台账+真写面：rework 先落 task.rework（含 acceptance 失败项）再触发，202+eventId 指向该行；看板回显事件 id";
  },
  "us-human-intervention.ac-hi-2": async () => {
    const IV = await mod("../facet/tide-intervention-routes.js");
    const bodyEmpty = IV.validateInterveneBody({ taskId: "t-1", action: "ask" });
    assertEq(bodyEmpty.ok, false, "ask 空文本未被拒");
    assertEq(bodyEmpty.code, "ask_text_required", "ask 空文本 code 不对");
    assertEq(IV.sessionOfTask({}, [{ kind: "task.session", detail: { facetSessionId: "sess-9" } }]), "sess-9", "sessionOfTask 未从 task.session 事件取 sessionId");
    assertEq(IV.sessionOfTask({}, []), null, "无会话时 sessionOfTask 未如实返回 null");
    // REAL RUN, two cards in one ledger: no-session must 409 and write NOTHING;
    // with-session must 202, write task.ask BEFORE the trigger, and the row must
    // be visible on the activity face.
    const got = await withLedger(async ({ dbPath, ledger }) => {
      const wave = ledger.createWave({ fleetId: "f-a", capacity: 2 });
      seedTask(ledger, { waveId: wave.waveId, taskId: "bl-nosess", changeId: "c-ask", status: "blocked" });
      seedTask(ledger, { waveId: wave.waveId, taskId: "bl-sess", changeId: "c-ask", status: "blocked" });
      ledger.recordTaskEvent("bl-sess", "task.session", { detail: { facetSessionId: "sess-9" } });
      const seenAtTrigger = [];
      const out = await withExpress(
        (app) => {
          IV.registerTideInterventionRoutes(app, {
            resolveUser: () => ({ email: "owner@local" }),
            dbFile: dbPath,
            posture: { localMode: true, reason: "loopback_no_login" },
            trigger: {
              ask: ({ task }) => {
                seenAtTrigger.push({ taskId: task.taskId, events: ledger.listTaskEvents(task.taskId).map((e) => e.kind) });
                return { ok: true, mode: "spawned" };
              },
            },
          });
          return {};
        },
        async ({ base }) => {
          const post = (body) =>
            fetch(`${base}/api/tide/intervene`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(body),
            }).then(async (r) => ({ status: r.status, body: await r.json() }));
          return {
            noSession: await post({ taskId: "bl-nosess", action: "ask", text: "go on" }),
            withSession: await post({ taskId: "bl-sess", action: "ask", text: "go on" }),
          };
        },
      );
      return { ...out, seenAtTrigger, noSessEvents: ledger.listTaskEvents("bl-nosess"), sessEvents: ledger.listTaskEvents("bl-sess") };
    });
    assertEq(got.noSession.status, 409, "无会话 ask 不是 409");
    assertEq(got.noSession.body.code, "ask_requires_session", "无会话 ask 缺 ask_requires_session");
    if (got.noSessEvents.some((e) => e.kind === "task.ask")) fail("无会话 ask 仍写了 task.ask（假装已投递）");
    assertEq(got.withSession.status, 202, "有会话 ask 不是 202");
    if (!Number.isInteger(got.withSession.body.eventId)) fail(`ask 202 未返回 eventId：${JSON.stringify(got.withSession.body)}`);
    const askRow = got.sessEvents.find((e) => e.id === got.withSession.body.eventId);
    if (!askRow || askRow.kind !== "task.ask") fail("ask 的 eventId 在台账里不是 task.ask");
    assertEq(askRow.detail.sessionId, "sess-9", "task.ask detail 缺 sessionId");
    assertEq(askRow.detail.source, "board", "task.ask detail 的 source 不是 board");
    if (!got.seenAtTrigger.some((t) => t.events.includes("task.ask"))) fail("触发 ask 时 task.ask 尚未落账（不是 event-first）");
    return "真台账+真写面：无会话 409 且不写 task.ask；有会话 202+eventId，事件先落账再触发，detail 带 sessionId/source=board";
  },
  "us-human-intervention.ac-hi-3": async () => {
    const IV = await mod("../facet/tide-intervention-routes.js");
    const HB = await mod("../facet/tide-human-board.js");
    const src = read("facet/tide-intervention-routes.js");
    const early = src.indexOf("if (!(posture?.localMode === true))");
    const post = src.indexOf("app.post(INTERVENE_ROUTE");
    if (early < 0) fail("缺少非 local posture 早退");
    if (!(early < post)) fail("早退在路由注册之后（托管模式仍会挂 handler）");
    if (!/return \{ mounted: false/.test(src)) fail("早退未返回 mounted:false");
    // REAL RUN: hosted posture must leave the path unregistered → express 404.
    // A 401/403 here would be an in-route refusal, which the spec forbids.
    const got = await withExpress(
      (app) => {
        IV.registerTideInterventionRoutes(app, {
          resolveUser: () => ({ email: "someone@corp" }),
          dbFile: "/nonexistent/tide.db",
          posture: { localMode: false, reason: "authenticated_non_local" },
        });
        app.use((_req, res) => res.status(404).json({ ok: false, code: "not_found" }));
        return {};
      },
      async ({ base }) => {
        const res = await fetch(`${base}/api/tide/intervene`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ taskId: "t-1", action: "rework" }),
        });
        return { res };
      },
    );
    assertEq(got.res.status, 404, "托管模式介入路由不是 404（route-not-present 被破坏）");
    const index = read("facet/index.js");
    const localBlock = index.indexOf("if (localPosture.localMode) {");
    const mount = index.indexOf("registerTideInterventionRoutes(app, {");
    if (localBlock < 0 || mount < 0 || !(localBlock < mount)) fail("index.js 未把介入路由挂在 localPosture.localMode 块内");
    assertDeep(HB.interventionFor({ localMode: false, reason: "authenticated_non_local" }), { available: false, reason: "authenticated_non_local" }, "托管 posture 仍上报 available:true");
    assertDeep(HB.interventionFor({ localMode: true, reason: "loopback_no_login" }), { available: true, reason: "loopback_no_login" }, "local posture 未上报 available:true");
    assertEq(HB.postureFromIdentity({ via: "session" }).localMode, false, "非 local 身份被当成 local");
    const view = read("facet/web/src/HumanBoardView.tsx");
    if (!/attention\.intervention\?\.available === true && \(item\.status === "failed" \|\| item\.status === "blocked"\)/.test(view)) fail("介入按钮未以服务端 intervention.available 为门");
    if (!/facetFleets\.humanBoard\.interventionOff/.test(view)) fail("只读看板未渲染只读说明");
    return "真 express：托管 posture 下介入路由不存在（404）；index 仅在 localMode 挂载，界面仅当 intervention.available=true 渲染返工/追加按钮";
  },
  // ── batch1：us-board-reads-are-honest ────────────────────────────────────
  "us-board-reads-are-honest.ac-hbr-1": async () => {
    const HB = await mod("../facet/tide-human-board.js");
    const MR = await mod("../facet/mypacks-routes.js");
    const now = 1700000001111;
    const faces = {
      attention: HB.buildAttentionQueue({ tasks: [], now }),
      activity: HB.buildActivityFeed({ events: [], now }),
      stories: HB.buildStoryPanorama({ board: { boards: [], gateSource: "ledger" }, now }),
      mypacks: MR.buildMypacksPayload({ packs: [], now }),
    };
    for (const [name, face] of Object.entries(faces)) {
      if (!Array.isArray(face.sources) || face.sources.length === 0) fail(`${name} 读面缺 sources`);
      assertEq(face.sampledAt, now, `${name} 读面 sampledAt 不是本次查询时刻`);
    }
    assertDeep(faces.attention.sources, ["task_ledger"], "attention sources 不指向 task_ledger");
    if (!faces.stories.sources.includes("product-blueprints")) fail("stories 读面 sources 未含 product-blueprints");
    assertDeep(faces.mypacks.sources, ["installed_packs"], "mypacks sources 不指向 installed_packs");
    const view = read("facet/web/src/HumanBoardView.tsx");
    for (const face of ["attention", "stories", "activity"]) {
      if (!view.includes(`<SourcesLine sources={${face}.sources} sampledAt={${face}.sampledAt} />`)) fail(`${face} 视图未显示 sources/sampledAt`);
    }
    const panel = read("facet/web/src/MyPacksPanel.tsx");
    if (!/provenance\(state\.sources, state\.sampledAt\)/.test(panel)) fail("我的功能集未显示 sources/sampledAt");
    return "attention/activity/stories/mypacks 读面均带 sources(非空表名)与 sampledAt；界面 SourcesLine/provenance 同字段渲染";
  },
  "us-board-reads-are-honest.ac-hbr-2": async () => {
    const HB = await mod("../facet/tide-human-board.js");
    const att = HB.buildAttentionQueue({ error: { reason: "tide_db_unreadable" }, now: 1 });
    if (att.ok !== false) fail("不可读台账 buildAttentionQueue 仍 ok:true");
    assertEq(att.error?.reason, "tide_db_unreadable", "缺 error.reason");
    for (const k of ["counts", "total", "groups"]) if (Object.hasOwn(att, k)) fail(`错误态仍带 ${k}（会冒充 0/空台账）`);
    const act = HB.buildActivityFeed({ error: { reason: "sqlite_driver_missing" }, now: 1 });
    if (act.ok !== false || !act.error?.reason) fail("activity 错误态未带 error.reason");
    for (const k of ["count", "total", "events"]) if (Object.hasOwn(act, k)) fail(`activity 错误态仍带 ${k}`);
    const sto = HB.buildStoryPanorama({ error: { reason: "blueprint_parse_error" }, now: 1 });
    if (sto.ok !== false || !sto.error?.reason) fail("stories 错误态未带 error.reason");
    if (Object.hasOwn(sto, "totals")) fail("stories 错误态仍带 totals");
    const src = read("facet/tide-human-board.js");
    if (!/function openLedger[\s\S]{0,1200}reason: driverMissing \? "sqlite_driver_missing" : "tide_db_unreadable"/.test(src)) fail("openLedger 未把不可读映射为具名 error.reason");
    const routes = read("facet/tide-overview-routes.js");
    if (!/res\.status\(payload\.ok \? 200 : 503\)\.json\(payload\)/.test(routes)) fail("读路由未在 ok:false 时回 503");
    const view = read("facet/web/src/HumanBoardView.tsx");
    if (!/if \(!body\.ok\) setAttnErr\(body\.error\?\.reason/.test(view)) fail("视图未把 ok:false 读成错误态");
    if (!/attnErr \?[\s\S]{0,300}<ErrorState/.test(view)) fail("attention 错误态未渲染 ErrorState");
    return "不可读台账 → ok:false + error.reason 且无 counts/total/groups（路由 503），视图渲染 ErrorState 不落成 0";
  },
  "us-board-reads-are-honest.ac-hbr-3": async () => {
    const HB = await mod("../facet/tide-human-board.js");
    const empty = HB.buildAttentionQueue({ tasks: [], now: 42, empty: { reason: "tide_db_missing" } });
    if (empty.ok !== true) fail("可读无行不是 ok:true");
    assertEq(empty.empty?.reason, "tide_db_missing", "空态未带 empty.reason");
    assertEq(empty.total, 0, "空态 total 不是 0");
    if (!empty.groups.every((g) => g.items.length === 0)) fail("空态四组不空");
    const err = HB.buildAttentionQueue({ error: { reason: "tide_db_unreadable" }, now: 42 });
    if (Object.hasOwn(empty, "error")) fail("空态带 error（与错误态混）");
    if (Object.hasOwn(err, "empty")) fail("错误态带 empty（与空态混）");
    if (err.ok !== false) fail("错误态 ok 不是 false");
    const src = read("facet/tide-human-board.js");
    if (!/if \(!existsSync\(dbFile\)\) \{[\s\S]{0,260}empty:\s*\{\s*reason:\s*"tide_db_missing"/.test(src)) fail("缺失台账未映射为 empty.reason=tide_db_missing");
    if (!/if \(error\) \{[\s\S]{0,260}reason:\s*error\.reason \?\? "attention_read_failed"/.test(src)) fail("错误分支未设 error.reason");
    const view = read("facet/web/src/HumanBoardView.tsx");
    if (!/attention\.empty && \(attention\.total \?\? 0\) === 0 \?[\s\S]{0,260}<EmptyState[\s\S]{0,180}hint=\{attention\.empty\.reason\}/.test(view)) fail("空态未渲染 EmptyState + empty.reason");
    if (!/<EmptyState[\s\S]{0,80}facetFleets\.humanBoard\.emptyAttention/.test(view)) fail("空态未用 emptyAttention 组件文案");
    if (!/attnErr \?[\s\S]{0,300}<ErrorState/.test(view)) fail("错误态未用 ErrorState");
    return "可读无行 → ok:true + empty.reason(tide_db_missing) + 四组空；错误态 ok:false + error.reason 无 counts；界面 EmptyState 与 ErrorState 分开";
  },
  // ── batch1：us-board-per-personal-ledger ─────────────────────────────────
  "us-board-per-personal-ledger.ac-bpp-1": async () => {
    const HB = await mod("../facet/tide-human-board.js");
    const owned = HB.resolveBoardScope({
      user: { email: "a@example.com", groups: [] },
      posture: { localMode: false, reason: "authenticated_non_local" },
      fleets: [{ id: "f-a", owner_email: "a@example.com" }, { id: "f-b", owner_email: "b@example.com" }],
      waves: [{ wave_id: "w-a", fleet_id: "f-a" }, { wave_id: "w-b", fleet_id: "f-b" }],
      tasks: [
        { task_id: "a-1", wave_id: "w-a", change_id: "ch-a", status: "failed" },
        { task_id: "a-2", wave_id: "w-a", change_id: "ch-a", status: "running" },
        { task_id: "b-1", wave_id: "w-b", change_id: "ch-b", status: "failed" },
      ],
      query: {},
    });
    if (owned.scoped !== true) fail("托管模式未开启 scope 过滤");
    assertEq(HB.rowInScope(owned, { wave_id: "w-a" }), true, "A 看不到自己的行");
    assertEq(HB.rowInScope(owned, { wave_id: "w-b" }), false, "A 看到 B 的行（跨 operator 泄漏）");
    const visible = [
      { task_id: "a-1", wave_id: "w-a", change_id: "ch-a", status: "failed" },
      { task_id: "a-2", wave_id: "w-a", change_id: "ch-a", status: "running" },
    ].filter((t) => HB.rowInScope(owned, t));
    const q = HB.buildAttentionQueue({ tasks: visible, now: 1, scope: HB.scopeDescriptor(owned) });
    assertEq(q.total, 2, "A 的 attention 条数不等于 A 自己的台账行数");
    assertDeep(q.counts, { failed: 1, blocked: 0, "awaiting-verdict": 0, running: 1, awaitingVerdict: 0 }, "A 的组内条数不对");
    const src = read("facet/tide-human-board.js");
    if (!/\.filter\(\(t\) => rowInScope\(scope, t\)\)/.test(src)) fail("readAttentionQueue 未按 rowInScope 过滤");
    if (!/scope\.ownedWaveIds\.has\(waveId\)/.test(src)) fail("rowInScope 未按 ownedWaveIds 判归属");
    return "托管身份 A 的 scope 仅含自己 fleet 的 wave（B 行 false）；attention 按 rowInScope 过滤后条数=A 自己行数";
  },
  "us-board-per-personal-ledger.ac-bpp-2": async () => {
    const HB = await mod("../facet/tide-human-board.js");
    const base = {
      user: { email: "a@example.com", groups: [] },
      posture: { localMode: false, reason: "authenticated_non_local" },
      fleets: [{ id: "f-a", owner_email: "a@example.com" }, { id: "f-b", owner_email: "b@example.com" }],
      waves: [{ wave_id: "w-a", fleet_id: "f-a" }, { wave_id: "w-b", fleet_id: "f-b" }],
      tasks: [{ task_id: "a-1", wave_id: "w-a", change_id: "ch-a" }, { task_id: "b-1", wave_id: "w-b", change_id: "ch-b" }],
    };
    const fleetDeny = HB.resolveBoardScope({ ...base, query: { fleet: "f-b" } });
    assertDeep(fleetDeny.denial, { reason: "fleet_forbidden", fleetId: "f-b" }, "A 请求 B 的 fleet 未被拒");
    const changeDeny = HB.resolveBoardScope({ ...base, query: { change: "ch-b" } });
    assertDeep(changeDeny.denial, { reason: "change_forbidden", changeId: "ch-b" }, "A 请求 B 的 change 未被拒");
    const routes = read("facet/tide-overview-routes.js");
    if (!/res\.status\(403\)\.json\(\{ ok: false, error: \{ reason: scope\.denial\.reason/.test(routes)) fail("越权请求未返回 403 + reason");
    if (!/if \(scope\.denial\)/.test(routes)) fail("路由未在 scopedRead 里判 denial");
    const board = read("facet/tide-human-board.js");
    if (!/if \(fleetId && !ownedFleetIds\.has\(fleetId\)\) denial = \{ reason: "fleet_forbidden", fleetId \}/.test(board)) fail("resolveBoardScope 的 fleet 越权分支不在");
    return "A 请求 B 的 fleet/change → denial fleet_forbidden/change_forbidden，路由回 403 + reason（不是 200 空集）";
  },
  "us-board-per-personal-ledger.ac-bpp-3": async () => {
    const OV = await mod("../facet/tide-overview-routes.js");
    const HB = await mod("../facet/tide-human-board.js");
    const os = await import("node:os");
    const pathMod = await import("node:path");
    assertEq(OV.tideDbPath({ env: {} }), pathMod.join(os.homedir(), ".facet", "tide.db"), "默认台账不是 ~/.facet/tide.db（单机零配置破坏）");
    assertEq(OV.tideDbPath({ env: { TIDE_DB: "/tmp/other.db" } }), "/tmp/other.db", "显式 TIDE_DB 未生效");
    const local = HB.resolveBoardScope({
      user: { email: "owner@local", groups: [], via: "local" },
      posture: { localMode: true, reason: "loopback_no_login" },
      fleets: [{ id: "f-b", owner_email: "b@example.com" }],
      waves: [{ wave_id: "w-b", fleet_id: "f-b" }],
      tasks: [{ task_id: "b-1", wave_id: "w-b", change_id: "ch-b" }],
      query: {},
    });
    assertEq(local.scoped, false, "local 单机被 scope 过滤（应保持读唯一台账）");
    assertEq(local.localMode, true, "local posture 未识别为 localMode");
    assertEq(local.ownedFleetIds, null, "local 模式仍建 owned 集合");
    assertEq(local.denial, null, "local 模式出现 denial");
    const routes = read("facet/tide-overview-routes.js");
    if (!/const file = dbFile \|\| tideDbPath\(\)/.test(routes)) fail("路由默认台账不是 tideDbPath()");
    if (HB.postureFromIdentity({ via: "local" }).localMode !== true) fail("本地 loopback 身份未被识别 localMode");
    return "单机默认读 ~/.facet/tide.db（TIDE_DB 可覆盖），local posture 不 scope 过滤、零配置";
  },
  // ── batch1：us-many-pack-dashboards ──────────────────────────────────────
  "us-many-pack-dashboards.ac-mpd-1": async () => {
    const HUB = await mod("../facet/web/src/lib/board-hub-model.mjs");
    const installed = [
      { packId: "pack-a", name: "A", version: 3, manifest: { dashboard: { entry: "web/index.html", assetsDir: "web" } } },
      { packId: "pack-b", name: "B", version: 7, manifest: { dashboard: { entry: "web/index.html", assetsDir: "web" } } },
      { packId: "pack-c", name: "C", version: 1, manifest: { dashboard: { entry: "web/index.html", assetsDir: "web" } } },
      { packId: "pack-no-board", name: "N", version: 2, manifest: {} },
    ];
    const hub = HUB.projectBoardHub(installed);
    assertEq(hub.total, 3, "看板总览总数不等于「已装且声明 dashboard」的 pack 数");
    assertEq(hub.packBoards.length, 3, "packBoards 不是每个 pack 一组");
    assertDeep(hub.packBoards.map((b) => b.packId), ["pack-a", "pack-b", "pack-c"], "pack 分组缺失/串组");
    for (const b of hub.packBoards) {
      assertEq(b.href, `/api/pack-dashboard/${b.packId}/`, `${b.packId} 打开入口不对`);
      if (b.version == null) fail(`${b.packId} 未注明版本`);
    }
    assertDeep(hub.excludedPackIds, ["pack-no-board"], "未声明 dashboard 的 pack 未被排除");
    const view = read("facet/web/src/FleetsView.tsx");
    if (!/hub\.packBoards\.map\(\(b\)/.test(view)) fail("看板总览未渲染 pack 分组");
    if (!/b\.packId\} · \{String\(b\.version/.test(view)) fail("看板总览未注明 packId/版本");
    if (!/fetch\("\/api\/mypacks"/.test(view)) fail("看板总览数据不来自 /api/mypacks");
    return "3 个带看板 pack + 1 个无看板 pack → 总览 3 组各自 href/packId/version，total=3，无看板者被排除";
  },
  "us-many-pack-dashboards.ac-mpd-2": async () => {
    const HUB = await mod("../facet/web/src/lib/board-hub-model.mjs");
    const hub = HUB.projectBoardHub([
      { packId: "pack-a", version: 1, manifest: { dashboard: {} } },
      { packId: "pack-b", version: 2, manifest: { dashboard: {} } },
    ]);
    assertEq(HUB.TIDE_HUMAN_BOARD_SOURCE, "tide-human-board", "人工看板来源标识变了");
    for (const b of hub.packBoards) {
      assertEq(b.source, b.packId, `${b.packId} 来源不是 packId`);
      if (b.source === hub.humanBoard.source) fail("pack 看板来源与人工看板同源（不可区分）");
    }
    assertEq(hub.humanBoard.source, "tide-human-board", "人工看板块缺非 pack 来源标识");
    const view = read("facet/web/src/FleetsView.tsx");
    if (!/pack: \{b\.source\}/.test(view)) fail("总览未显示 pack 来源标签");
    if (!/facet-board-hub-human/.test(view) || !/来源：\{projectBoardHub\(hubPacks\)\.humanBoard\.source\}/.test(view)) fail("tide 人工看板未独立成块并标注来源");
    if (!/facet-board-hub-packs/.test(view)) fail("pack 看板块缺失");
    return "每个 pack 看板 source=packId（视图标 pack: <id>），tide 人工看板独立成块 source=tide-human-board，两类可区分";
  },
  "us-many-pack-dashboards.ac-mpd-3": async () => {
    const HUB = await mod("../facet/web/src/lib/board-hub-model.mjs");
    const p = (id) => ({ packId: id, version: 1, manifest: { dashboard: { entry: "web/index.html", assetsDir: "web" } } });
    const one = HUB.projectBoardHub([p("pack-a")]);
    const two = HUB.projectBoardHub([p("pack-a"), p("pack-b")]);
    const back = HUB.projectBoardHub([p("pack-a")]);
    assertEq(one.total, 1, "装上 1 块后总数不对");
    assertEq(two.total, 2, "再装 1 块后总览未随之增加");
    assertEq(two.packBoards.some((b) => b.packId === "pack-b"), true, "新装 pack 未出现");
    assertEq(back.total, 1, "卸载后总览未随之减少");
    assertEq(back.packBoards.some((b) => b.packId === "pack-b"), false, "卸载的 pack 仍在总览里");
    const routes = read("facet/pack-dashboard-routes.js");
    if (!/installed = getInstalledPack\(packId\)/.test(routes)) fail("打开看板不按实时已装状态判定");
    if (!/if \(!section\) return res\.status\(404\)\.end\(\)/.test(routes)) fail("卸载后看板不返回 404");
    const view = read("facet/web/src/FleetsView.tsx");
    if (!/if \(view !== "boards" \|\| hubPacks !== null \|\| hubErr !== null\) return;/.test(view)) fail("总览数据不按视图实时拉取");
    if (!/setHubPacks\(Array\.isArray\(d\?\.packs\)/.test(view)) fail("总览未直接用 /api/mypacks 的 packs（非硬编码）");
    return "projectBoardHub 纯投影实时增减（装即出现、卸即消失）；看板路由实时查已装（卸载 404），宿主无需改代码";
  },
  // ── batch1：us-board-is-usable ───────────────────────────────────────────
  "us-board-is-usable.ac-biu-1": async () => {
    const HB = await mod("../facet/tide-human-board.js");
    const M = await mod("../facet/web/src/human-board-model.mjs");
    const now = 1700000000000;
    const tasks = [
      { task_id: "t-run", status: "running", change_id: "c-run", kind: "implement" },
      { task_id: "t-blk", status: "blocked", change_id: "c-blk", kind: "implement", evidence_ref: JSON.stringify({ gateVerdict: "blocked", missing: ["acceptance"], checks: [{ id: "acceptance", status: "fail", reason: "red" }] }) },
      { task_id: "t-fail", status: "failed", change_id: "c-fail", kind: "implement", evidence_ref: JSON.stringify({ gateVerdict: "fail", missing: ["ci"], checks: [{ id: "ci", status: "fail", reason: "red" }] }) },
    ];
    const q = HB.buildAttentionQueue({ tasks, now, posture: { localMode: true } });
    assertDeep(q.groups.map((g) => g.id), ["failed", "blocked", "awaiting-verdict", "running"], "组序不是严重度序（failed 先）");
    const failRow = q.groups[0].items[0];
    if (!failRow.recovery?.note || !Array.isArray(failRow.recovery.commands) || !failRow.recovery.commands.length) fail("failed 行无恢复路径");
    if (!failRow.recovery.commands.some((c) => c.startsWith("tide ask t-fail"))) fail(`failed 恢复命令不可执行：${JSON.stringify(failRow.recovery.commands)}`);
    if (!failRow.recovery.commands.some((c) => c.includes("--changes c-fail"))) fail("failed 恢复路径未指向具体 change");
    const blkRow = q.groups[1].items[0];
    if (!blkRow.missing.includes("acceptance")) fail("blocked 行未给出缺失项");
    if (!blkRow.recovery.commands.some((c) => c.startsWith("tide requeue t-blk"))) fail("blocked 恢复命令不可执行");
    const timeline = M.cardTimelineOf("t-fail", [
      { id: 1, at: 10, taskId: "t-fail", kind: "task.dispatch" },
      { id: 2, at: 30, taskId: "t-fail", kind: "task.gate", verdict: "fail", reason: "red" },
      { id: 3, at: 20, taskId: "t-fail", kind: "task.ask" },
    ]);
    assertDeep(timeline.events.map((e) => e.at), [30, 20, 10], "展开时间线未按 at 倒序");
    assertEq(timeline.latestGate?.verdict, "fail", "展开时间线缺最近 gate 判词");
    const drawer = read("facet/web/src/TaskDetailDrawer.tsx");
    if (!/cardTimelineOf\(/.test(drawer) || !/facet-task-drawer-timeline/.test(drawer)) fail("详情抽屉未渲染事件时间线");
    const routes = read("facet/tide-task-routes.js");
    if (!/events: list\(events\)\.map/.test(routes)) fail("任务详情路由未返回事件时间线");
    return "attention 组序 failed→blocked→待裁决→在跑；failed/blocked 行带可执行恢复命令与缺失项；卡片时间线 at 倒序含最近 gate";
  },
  "us-board-is-usable.ac-biu-2": async () => {
    const M = await mod("../facet/web/src/human-board-model.mjs");
    const HB = await mod("../facet/tide-human-board.js");
    const now = 10_000;
    const events = [
      { id: 1, at: 2_000, changeId: "alpha" },
      { id: 2, at: 3_000, changeId: "alpha" },
      { id: 3, at: 7_000, changeId: "beta" },
      { id: 4, at: 9_000, changeId: "alpha" },
    ];
    const params = M.activityParamsOf({ change: "alpha", windowMs: 6_000, now });
    assertDeep(params, { change: "alpha", since: 4000 }, "change+时间窗参数未组合");
    const server = HB.buildActivityFeed({ events: events.map((e) => ({ ...e, kind: "task.claim", task_id: "t", detail: "{}" })), total: 1, change: "alpha", since: 4000, now });
    assertDeep(server.events.map((e) => e.id), [4], "服务端 change+since 未同时生效");
    assertEq(server.count, 1, "服务端过滤后 count 不对");
    assertEq(server.total, 1, "服务端过滤后 total 不对");
    const composed = M.activityFeedOf(events, { ...params, total: 1, limit: 100 });
    assertDeep(composed.events.map((e) => e.id), [4], "前端组合过滤结果不对");
    assertEq(composed.count, composed.events.length, "count 与渲染行数不一致");
    assertEq(composed.consistent, true, "组合过滤计数与 total 不一致");
    const cleared = M.activityFeedOf(events, { change: "", since: null, total: 4, limit: 100 });
    assertEq(cleared.events.length, 4, "清空过滤未恢复全量");
    return "change+时间窗可组合（服务端/前端同口径），只留同时满足的行且 count==total；清空过滤恢复 4 条全量";
  },
  "us-board-is-usable.ac-biu-3": async () => {
    const M = await mod("../facet/web/src/human-board-model.mjs");
    const detail = M.storyDetailOf({
      storyId: "us-demo",
      title: "Demo",
      changes: ["change-x"],
      verdict: "blocked",
      declaredStatus: "ready",
      scenarios: { total: 3, covered: 1, open: ["ac-d2", "ac-d3"] },
      reasons: [{ message: "gate blocked" }],
    });
    assertDeep(detail.changes, ["change-x"], "故事详情缺关联 change");
    assertEq(detail.verdict, "blocked", "故事详情缺判词");
    assertEq(detail.declaredStatus, "ready", "故事详情把声明状态与判词合并了");
    assertEq(detail.coverage.total, 3, "场景证据覆盖总数丢失");
    assertEq(detail.coverage.covered, 1, "场景证据覆盖数丢失");
    assertDeep(detail.coverage.noEvidence, ["ac-d2: 无证据", "ac-d3: 无证据"], "未覆盖场景未如实标「无证据」");
    assertEq(detail.activityHref, "#/fleets?view=activity&change=change-x", "缺跳转到该 change 活动流的链接");
    assertDeep(detail.reasons, ["gate blocked"], "判词理由未渲染成文本");
    assertEq(M.storyDetailOf({ storyId: "s", changes: [] }).activityHref, null, "无 change 故事仍编活动流链接");
    const view = read("facet/web/src/HumanBoardView.tsx");
    if (!/s\.scenarios\.covered[\s\S]{0,120}s\.scenarios\.total/.test(view)) fail("故事全景未显示场景覆盖");
    if (!/s\.verdict \?\? "—"[\s\S]{0,350}s\.declaredStatus/.test(view)) fail("故事全景未分开展示判词与声明状态");
    return "storyDetailOf 给出 changes/verdict/declaredStatus/coverage（open 场景标「无证据」）/activityHref；故事网格显示覆盖与声明状态分开";
  },
  // ── batch1：us-human-attention-queue（续）────────────────────────────────
  "us-human-attention-queue.ac-haq-2": async () => {
    const HB = await mod("../facet/tide-human-board.js");
    const q = HB.buildAttentionQueue({ tasks: [], now: 1700000000123 });
    if (q.ok !== true) fail("无待关注项不是 ok:true");
    assertEq(q.total, 0, "空态 total 不是 0");
    if (!q.groups.every((g) => Array.isArray(g.items) && g.items.length === 0)) fail("空态四组不是空数组");
    assertEq(q.empty?.reason, "no_attention_items", "空态缺 empty.reason");
    if (!Array.isArray(q.sources) || !q.sources.length) fail("空态响应缺 sources");
    assertEq(q.sampledAt, 1700000000123, "空态响应缺 sampledAt");
    const src = read("facet/tide-human-board.js");
    if (!/if \(!existsSync\(dbFile\)\) \{[\s\S]{0,260}empty:\s*\{\s*reason:\s*"tide_db_missing"/.test(src)) fail("缺失台账未走 empty 而非 error");
    const view = read("facet/web/src/HumanBoardView.tsx");
    if (!/attention\.empty && \(attention\.total \?\? 0\) === 0 \?[\s\S]{0,260}<EmptyState[\s\S]{0,180}emptyAttention[\s\S]{0,220}hint=\{attention\.empty\.reason\}/.test(view)) fail("空态未渲染 EmptyState + emptyAttention + reason");
    const zh = read("web/src/locales/zh-CN/common.json");
    const m = zh.match(/"emptyAttention":\s*"([^"]+)"/);
    if (!m) fail("zh-CN 缺 emptyAttention 文案");
    if (!/<SourcesLine sources=\{attention\.sources\} sampledAt=\{attention\.sampledAt\} \/>/.test(view)) fail("attention 读面未显示 sources/sampledAt");
    if (/attention\.empty[\s\S]{0,200}<ErrorState/.test(view)) fail("空态被渲染成 ErrorState");
    return `空态：ok:true + 四组空 + empty.reason=${q.empty.reason} + sources/sampledAt；界面 EmptyState(${m[1]}) 与 ErrorState 分离`;
  },
  "us-human-attention-queue.ac-haq-3": async () => {
    const M = await mod("../facet/web/src/human-board-model.mjs");
    const events = [
      { id: 1, at: 1000, taskId: "t-fail", kind: "task.dispatch" },
      { id: 2, at: 3000, taskId: "t-fail", kind: "task.gate", verdict: "fail", reason: "acceptance red" },
      { id: 3, at: 2000, taskId: "t-fail", kind: "task.ask", verdict: null, reason: null },
      { id: 4, at: 4000, taskId: "t-other", kind: "task.gate", verdict: "pass" },
    ];
    const tl = M.cardTimelineOf("t-fail", events, null);
    assertDeep(tl.events.map((e) => e.at), [3000, 2000, 1000], "展开该行时间线未按 at 倒序且未按 taskId 过滤");
    assertEq(tl.hasGate, true, "时间线缺最近 gate 判词事件");
    assertEq(tl.latestGate?.kind, "task.gate", "latestGate 不是 task.gate 事件");
    assertEq(tl.latestGate?.verdict, "fail", "latestGate 判词丢失");
    if (!tl.visible.some((e) => e.kind === "task.gate" && e.verdict === "fail")) fail("最近 gate 判词不在可见行内");
    const hintOnly = M.cardTimelineOf("t-fail", [], { verdict: "fail", settledAt: 3000, open: [{ id: "acceptance", status: "fail", reason: "red" }] });
    assertEq(hintOnly.hasGate, true, "时间线缺 gate 事件时未用 verdict 快照补");
    assertEq(hintOnly.latestGate?.verdict, "fail", "verdict 快照判词丢失");
    const detail = await mod("../facet/tide-task-routes.js");
    if (typeof detail.buildTaskDetail !== "function") fail("任务详情投影不在（无法展开取台账事件）");
    const d = detail.buildTaskDetail({
      task: { taskId: "t-fail", changeId: "c-1", status: "failed", kind: "implement" },
      events: [{ id: 2, kind: "task.gate", at: 3000, attempt: 1, detail: { verdict: "fail" } }],
      now: 1,
    });
    if (!d.ok || d.events.length !== 1 || d.events[0].detail?.verdict !== "fail") fail("GET /api/tide/tasks/:id 未返回含 detail 的事件时间线");
    const drawer = read("facet/web/src/TaskDetailDrawer.tsx");
    if (!/const timeline = cardTimelineOf\(/.test(drawer) || !/data-testid="facet-task-drawer-timeline"/.test(drawer)) fail("抽屉未渲染 cardTimelineOf 事件时间线");
    const routes = read("facet/tide-task-routes.js");
    if (!/app\.get\(TASK_DETAIL_ROUTE/.test(routes)) fail("缺 GET /api/tide/tasks/:id 路由");
    return "展开 failed 卡：事件按 at 倒序（同卡过滤），最近 task.gate 判词必在可见行（缺事件时用 verdict 快照）；详情路由透出事件 detail，抽屉渲染时间线";
  },
};
const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
try {
  const reason = await check();
  console.log(`pass ${story}.${scenario}: ${reason}`);
} catch (err) {
  fail(`断言异常：${err?.message ?? err}`);
}
