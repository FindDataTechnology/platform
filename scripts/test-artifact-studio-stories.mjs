#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario or --all；无参被单元分片收集不算失败
// artifact-studio 故事场景判据（product-blueprints/artifact-studio.yaml us-as-reviewable-artifact）：
//   A1 —— 含看板面板的产物在评审读面带每块面板的取数时间；刷新后仍为旧数据的面板标「陈旧」并保留真实旧取数时间
//   A2 —— 面板快照无取数时间时明示「时间未知」，不留空白冒充新鲜
// 真跑仓内实现：facet/artifact-routes.js 的 /api/artifacts* 路由处理器 + lib/artifact-ledger.js 的
// 面板新鲜度核心（artifact-panel-freshness/1）+ facet/web/public/artifacts.html 的面板卡接线；
// 不触网、不依赖外部 PG。判据不成立时具名 FAIL 非零退出，不放绿。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { registerArtifactRoutes } from "../facet/artifact-routes.js";
import {
  ARTIFACT_PANEL_SCHEMA,
  PANEL_STALE_LABEL,
  PANEL_TIME_UNKNOWN_LABEL,
  annotateArtifactPanels,
  buildPanelFreshness,
  normalizeArtifact,
} from "../lib/artifact-ledger.js";
import { makeMemoryArtifactStore } from "../test/artifact-memory-store.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const STORY = "us-as-reviewable-artifact";
const UI_FILE = path.join(ROOT, "facet", "web", "public", "artifacts.html");

const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : null;
};
const story = arg("story");
const scenario = arg("scenario");
const all = process.argv.includes("--all");
if (!story && !all) {
  console.log("usage: --story us-as-reviewable-artifact --scenario A1|A2 | --all（acceptance 探针，无参即空跑）");
  process.exit(0);
}
if (story && story !== STORY) {
  console.error(`fail: unknown story ${story}`);
  process.exit(2);
}

function must(cond, msg) {
  if (!cond) throw new Error(msg);
}

function readUi() {
  try {
    return fs.readFileSync(UI_FILE, "utf8");
  } catch (err) {
    throw new Error(`读不到 /artifacts 页面 ${path.relative(ROOT, UI_FILE)}：${err?.message ?? err}`);
  }
}

function setup() {
  const routes = [];
  const app = {
    get: (p, handler) => routes.push({ method: "GET", path: p, handler }),
    post: (p, handler) => routes.push({ method: "POST", path: p, handler }),
    options: (p, handler) => routes.push({ method: "OPTIONS", path: p, handler }),
    routes,
  };
  app.call = async (method, p, { params = {}, query = {}, body = {}, headers = {} } = {}) => {
    const handler = routes.find((r) => r.method === method && r.path === p)?.handler;
    if (!handler) throw new Error(`route not registered: ${method} ${p}`);
    const res = {
      statusCode: 200,
      headers: {},
      body: null,
      sent: null,
      setHeader(k, v) {
        this.headers[k.toLowerCase()] = v;
      },
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(obj) {
        this.body = obj;
        return this;
      },
      send(text) {
        this.sent = text;
        return this;
      },
      sendStatus(code) {
        this.statusCode = code;
        return this;
      },
    };
    await handler({ method, params, query, body, headers }, res);
    return res;
  };
  const store = makeMemoryArtifactStore();
  registerArtifactRoutes(app, {
    resolveUser: () => ({ email: "reviewer@t1", tenantId: "t1", groups: [] }),
    createStore: () => store,
    now: () => 1_800_000_000_000,
    env: {},
  });
  return { app };
}

function assertUiWiring(ui, { stale }) {
  must(/const PANEL_TIME_UNKNOWN_LABEL = "时间未知";/.test(ui), "页面缺 PANEL_TIME_UNKNOWN_LABEL = 时间未知");
  must(/const PANEL_STALE_LABEL = "陈旧";/.test(ui), "页面缺 PANEL_STALE_LABEL = 陈旧");
  must(/const a = data\.artifact;/.test(ui), "详情渲染未读取 GET /api/artifacts/:id 的 artifact 摘要");
  must(/const pf = a\.panelFreshness;/.test(ui), "页面面板预览未消费 panelFreshness");
  must(
    /if \(renderer === "json" \|\| renderer === "evidence"\) \{[\s\S]{0,300}const panels = previewPanels\(a\);/.test(ui),
    "结构化/看板 renderer 预览未调用 previewPanels",
  );
  must(/panelSummaryBadges\(a\.panelFreshness\)/.test(ui), "列表/详情未渲染 panelFreshness 汇总徽章");
  must(/取数时间：\$\{esc\(timeLabel\)\}/.test(ui), "面板卡未渲染「取数时间：<label>」");
  if (stale) {
    must(
      /if \(p\.stale\) out\.push\(badge\("panel-stale", p\.staleLabel \|\| PANEL_STALE_LABEL\)\)/.test(ui),
      "面板卡未按 p.stale 渲染陈旧徽章",
    );
  } else {
    must(
      /if \(p\.timeUnknown \|\| p\.timeKnown === false\) out\.push\(badge\("panel-unknown", PANEL_TIME_UNKNOWN_LABEL\)\)/.test(ui),
      "面板卡未对无取数时间渲染「时间未知」徽章",
    );
    must(
      /const timeLabel = timeKnown \? p\.fetchedAtLabel : PANEL_TIME_UNKNOWN_LABEL;/.test(ui),
      "无取数时间面板卡未回落「时间未知」",
    );
  }
}

async function checkA1() {
  const t1 = "2026-12-05T08:00:00.000Z";
  const t2 = "2026-12-05T09:00:00.000Z";
  const panelContent = (revenueAt, ordersAt) =>
    JSON.stringify({
      panels: [
        { id: "revenue", title: "收入", type: "number", fetchedAt: revenueAt, value: 100 },
        { id: "orders", title: "订单", type: "number", fetchedAt: ordersAt, value: 42 },
      ],
    });

  const { app } = setup();
  let res = await app.call("POST", "/api/artifacts", {
    body: { id: "art-reviewable-a1", title: "经营看板", kind: "dashboard", content: panelContent(t1, t1) },
  });
  must(res.statusCode === 201, `登记看板产物失败：HTTP ${res.statusCode} ${JSON.stringify(res.body)}`);
  const created = res.body.artifact;
  must(created.revision === 1, `新产物 revision=${created.revision}（应 1）`);
  must(created.panelFreshness?.schema === ARTIFACT_PANEL_SCHEMA, `缺 ${ARTIFACT_PANEL_SCHEMA} 面板新鲜度块`);
  must(
    created.panelFreshness.total === 2 && created.panelFreshness.stale === 0 && created.panelFreshness.unknown === 0,
    `新看板面板新鲜度汇总不对：${JSON.stringify({ total: created.panelFreshness.total, stale: created.panelFreshness.stale, unknown: created.panelFreshness.unknown })}`,
  );
  for (const id of ["revenue", "orders"]) {
    const panel = created.panelFreshness.panels.find((p) => p.id === id);
    must(
      panel && panel.fetchedAtIso === t1 && panel.timeLabel === t1 && panel.timeKnown === true && panel.fresh === true,
      `评审读面面板 ${id} 未带取数时间 ${t1}：${JSON.stringify(panel)}`,
    );
  }

  // 评审者打开详情：每个面板都带取数时间。
  res = await app.call("GET", "/api/artifacts/:artifactId", { params: { artifactId: "art-reviewable-a1" } });
  must(res.statusCode === 200, `详情读面失败：HTTP ${res.statusCode}`);
  const detailView = res.body.artifact.panelFreshness;
  must(detailView?.total === 2, `详情读面 panelFreshness.total=${detailView?.total}（应 2）`);
  for (const id of ["revenue", "orders"]) {
    const panel = detailView.panels.find((p) => p.id === id);
    must(panel?.fetchedAtIso === t1 && panel?.timeLabel === t1, `详情读面面板 ${id} 缺取数时间 ${t1}`);
  }

  // 评审动作返回的产物读面同样携带逐面板取数时间。
  res = await app.call("POST", "/api/artifacts/:artifactId/reviews", {
    params: { artifactId: "art-reviewable-a1" },
    body: { decision: "approve", note: "面板取数时间可核" },
  });
  must(res.statusCode === 200, `评审提交失败：HTTP ${res.statusCode}`);
  must(
    res.body.artifact?.panelFreshness?.panels?.find((p) => p.id === "orders")?.fetchedAtIso === t1,
    "评审响应里的面板读面缺取数时间",
  );

  res = await app.call("POST", "/api/artifacts/:artifactId/publish", {
    params: { artifactId: "art-reviewable-a1" },
    body: { note: "首发" },
  });
  must(res.statusCode === 200, `发布失败：HTTP ${res.statusCode}`);
  must(res.body.published?.panelFreshness?.total === 2, "发布快照缺面板新鲜度");
  for (const panel of res.body.published.panelFreshness.panels) {
    must(panel.fetchedAtIso === t1, `发布快照面板 ${panel.id} 取数时间不是 ${t1}`);
  }

  // 刷新草稿：revenue 取数时间前进到 t2；orders 仍是旧快照 t1，且不带任何 kept 标记——
  // 靠与上一版对比判定「仍为旧数据」，必须标陈旧并保留真实旧取数时间。
  res = await app.call("POST", "/api/artifacts", {
    body: { id: "art-reviewable-a1", content: panelContent(t2, t1) },
  });
  must(res.statusCode === 200, `刷新草稿失败：HTTP ${res.statusCode} ${JSON.stringify(res.body)}`);
  must(res.body.artifact.revision === 2, `刷新后 revision=${res.body.artifact.revision}（应 2）`);
  must(res.body.artifact.hasUnpublishedChanges === true, "刷新后未标记草稿有未发布变更");
  const refreshed = res.body.artifact.panelFreshness;
  must(
    refreshed.schema === ARTIFACT_PANEL_SCHEMA &&
      refreshed.total === 2 &&
      refreshed.fresh === 1 &&
      refreshed.stale === 1 &&
      refreshed.unknown === 0,
    `刷新后汇总不对：${JSON.stringify({ total: refreshed.total, fresh: refreshed.fresh, stale: refreshed.stale, unknown: refreshed.unknown })}`,
  );
  const revenue = refreshed.panels.find((p) => p.id === "revenue");
  const orders = refreshed.panels.find((p) => p.id === "orders");
  must(revenue.state === "fresh" && revenue.fetchedAtIso === t2 && revenue.timeLabel === t2, `revenue 未更新为新鲜 t2：${JSON.stringify(revenue)}`);
  must(
    orders.state === "stale" &&
      orders.stale === true &&
      orders.fresh === false &&
      orders.staleLabel === PANEL_STALE_LABEL &&
      Array.isArray(orders.badges) &&
      orders.badges.includes(PANEL_STALE_LABEL),
    `刷新后仍为旧数据的 orders 未被标陈旧：${JSON.stringify(orders)}`,
  );
  must(
    orders.fetchedAtIso === t1 && orders.timeLabel === t1,
    `陈旧面板未保留真实旧取数时间 ${t1}（收到 ${orders.fetchedAtIso}）`,
  );
  must(/旧数据|未前进/.test(String(orders.reason ?? "")), `陈旧面板缺陈旧原因：${orders.reason}`);

  // 刷新后评审读面：草稿标陈旧，线上已发布快照仍保留自己的旧取数时间。
  res = await app.call("GET", "/api/artifacts/:artifactId", { params: { artifactId: "art-reviewable-a1" } });
  must(res.statusCode === 200, `刷新后详情读面失败：HTTP ${res.statusCode}`);
  const draftFresh = res.body.draft.panelFreshness;
  must(draftFresh.stale === 1, `刷新后详情草稿 stale=${draftFresh.stale}（应 1）`);
  const draftOrders = draftFresh.panels.find((p) => p.id === "orders");
  must(draftOrders.state === "stale" && draftOrders.fetchedAtIso === t1, `刷新后详情 orders 状态/取数时间不对：${JSON.stringify(draftOrders)}`);
  for (const panel of res.body.published.panelFreshness.panels) {
    must(panel.fetchedAtIso === t1, `线上已发布面板 ${panel.id} 取数时间被改写：${panel.fetchedAtIso}`);
  }

  res = await app.call("GET", "/api/artifacts", { query: {} });
  must(res.statusCode === 200, `列表读面失败：HTTP ${res.statusCode}`);
  const listView = res.body.artifacts[0].panelFreshness;
  must(listView.stale === 1, `列表读面 stale=${listView.stale}（应 1）`);
  must(listView.panels.find((p) => p.id === "revenue").fetchedAtIso === t2, "列表读面 revenue 取数时间不是 t2");
  must(listView.panels.find((p) => p.id === "orders").fetchedAtIso === t1, "列表读面 orders 取数时间不是旧 t1");

  // 纯账本刷新（不依赖路由/发布快照）：上一版对比同样标陈旧；刷新边界把早于边界的取数标陈旧。
  const before = normalizeArtifact(
    { id: "art-reviewable-ledger", title: "看板", kind: "dashboard", content: panelContent(t1, t1) },
    { now: 1_800_000_000_000 },
  );
  const after = normalizeArtifact(
    { id: "art-reviewable-ledger", content: panelContent(t2, t1) },
    { now: 1_800_000_001_000, existing: before },
  );
  const ledgerView = annotateArtifactPanels(after, { previousArtifact: before, refreshedAt: t2 });
  const ledgerOrders = ledgerView.panels.find((p) => p.id === "orders");
  const ledgerRevenue = ledgerView.panels.find((p) => p.id === "revenue");
  must(
    ledgerOrders.state === "stale" && ledgerOrders.fetchedAtIso === t1 && ledgerOrders.staleBecause === "kept",
    `纯账本刷新未把未前进的面板标陈旧：${JSON.stringify(ledgerOrders)}`,
  );
  must(ledgerRevenue.state === "fresh" && ledgerRevenue.fetchedAtIso === t2, `纯账本刷新 revenue 状态不对：${JSON.stringify(ledgerRevenue)}`);
  const boundary = buildPanelFreshness(
    [
      { id: "p1", title: "旧", fetchedAt: t1 },
      { id: "p2", title: "新", fetchedAt: t2 },
    ],
    { refreshedAt: t2 },
  );
  must(
    boundary.panels.find((p) => p.id === "p1").state === "stale" &&
      boundary.panels.find((p) => p.id === "p1").staleBecause === "before_refresh" &&
      boundary.panels.find((p) => p.id === "p2").state === "fresh",
    `刷新边界判定不对：${JSON.stringify(boundary.panels)}`,
  );

  assertUiWiring(readUi(), { stale: true });
  return "登记/评审/发布读面每块面板带取数时间 t1；刷新草稿后 revenue 更新为新鲜 t2、orders 仍为 t1 且被标「陈旧」（保留真实旧时间）；详情/列表/纯账本/刷新边界一致，/artifacts 页面按 panelFreshness 渲染取数时间与陈旧徽章";
}

async function checkA2() {
  const { app } = setup();
  let res = await app.call("POST", "/api/artifacts", {
    body: {
      id: "art-reviewable-a2",
      title: "口径看板",
      kind: "dashboard",
      content: JSON.stringify({
        panels: [
          { id: "known", title: "收入", fetchedAt: "2026-12-05T08:00:00Z" },
          { id: "missing", title: "订单" },
          { id: "invalid", title: "时间非法", fetchedAt: "not-a-time" },
          { id: "empty", title: "空白时间", fetchedAt: "" },
        ],
      }),
    },
  });
  must(res.statusCode === 201, `登记无时间面板看板失败：HTTP ${res.statusCode} ${JSON.stringify(res.body)}`);
  const view = res.body.artifact.panelFreshness;
  must(
    view.schema === ARTIFACT_PANEL_SCHEMA && view.total === 4 && view.fresh === 1 && view.unknown === 3,
    `无取数时间看板汇总不对：${JSON.stringify({ total: view.total, fresh: view.fresh, unknown: view.unknown })}`,
  );
  for (const id of ["missing", "invalid", "empty"]) {
    const panel = view.panels.find((p) => p.id === id);
    must(panel, `面板读面缺 ${id}`);
    must(panel.state === "unknown" && panel.timeUnknown === true && panel.fresh === false, `面板 ${id} 未判为时间未知/非新鲜：${JSON.stringify(panel)}`);
    must(panel.fetchedAt === null && panel.fetchedAtIso === null, `面板 ${id} 编造了取数时间：${JSON.stringify(panel)}`);
    must(
      panel.fetchedAtLabel === PANEL_TIME_UNKNOWN_LABEL &&
        panel.timeLabel === PANEL_TIME_UNKNOWN_LABEL &&
        panel.timeLabel === "时间未知",
      `面板 ${id} 未明示「时间未知」：${JSON.stringify({ timeLabel: panel.timeLabel, fetchedAtLabel: panel.fetchedAtLabel })}`,
    );
    must(Array.isArray(panel.badges) && panel.badges.includes(PANEL_TIME_UNKNOWN_LABEL), `面板 ${id} 徽章缺「时间未知」`);
    must(String(panel.reason ?? "").includes("没有取数时间"), `面板 ${id} 缺时间未知原因：${panel.reason}`);
  }
  must(view.panels.find((p) => p.id === "known").timeLabel === "2026-12-05T08:00:00.000Z", "有取数时间面板的标签被误改");

  res = await app.call("GET", "/api/artifacts/:artifactId", { params: { artifactId: "art-reviewable-a2" } });
  must(res.statusCode === 200, `详情展示失败：HTTP ${res.statusCode}`);
  const detailUnknown = res.body.artifact.panelFreshness.panels.find((p) => p.id === "missing");
  must(detailUnknown?.timeLabel === "时间未知" && detailUnknown?.fresh === false, "详情读面无取数时间面板未明示「时间未知」");

  res = await app.call("GET", "/api/artifacts", { query: {} });
  must(res.statusCode === 200, `列表展示失败：HTTP ${res.statusCode}`);
  must(res.body.artifacts[0].panelFreshness.unknown === 3, `列表读面 unknown=${res.body.artifacts[0].panelFreshness.unknown}（应 3）`);
  must(
    res.body.artifacts[0].panelFreshness.panels.find((p) => p.id === "missing").timeLabel === "时间未知",
    "列表读面无取数时间面板未明示「时间未知」",
  );

  // 纯账本：spec.panels 定义而快照无时间时同样明示「时间未知」，且绝不判 fresh。
  const specOnly = normalizeArtifact(
    {
      id: "art-reviewable-spec-a2",
      title: "规格看板",
      kind: "dashboard",
      spec: { panels: [{ id: "p1", title: "收入" }] },
      content: JSON.stringify({ panels: [] }),
    },
    { now: 1_800_000_000_000 },
  );
  const specView = annotateArtifactPanels(specOnly);
  must(specView.total === 1 && specView.unknown === 1, `spec-only 看板汇总不对：${JSON.stringify({ total: specView.total, unknown: specView.unknown })}`);
  must(
    specView.panels[0].timeLabel === "时间未知" && specView.panels[0].fetchedAtLabel === "时间未知" && specView.panels[0].fresh === false,
    `spec-only 面板未明示「时间未知」：${JSON.stringify(specView.panels[0])}`,
  );
  const direct = buildPanelFreshness([{ id: "p", title: "无时间" }]);
  must(
    direct.panels[0].timeLabel === PANEL_TIME_UNKNOWN_LABEL &&
      direct.panels[0].timeUnknown === true &&
      direct.panels[0].fresh === false &&
      direct.panels[0].badges.includes(PANEL_TIME_UNKNOWN_LABEL),
    `buildPanelFreshness 对无取数时间面板未明示「时间未知」：${JSON.stringify(direct.panels[0])}`,
  );

  assertUiWiring(readUi(), { stale: false });
  return "缺失/非法/空白取数时间面板及 spec-only 面板均明示「时间未知」（state=unknown、fresh=false、timeLabel/fetchedAtLabel 与徽章非空）；详情/列表/纯账本一致，/artifacts 页面渲染「时间未知」徽章与取数时间回落文案";
}

const CHECKS = {
  A1: checkA1,
  A2: checkA2,
};

if (all) {
  let failed = 0;
  for (const [id, run] of Object.entries(CHECKS)) {
    try {
      const detail = await run();
      console.log(`pass ${STORY}.${id}: ${detail}`);
    } catch (err) {
      failed += 1;
      console.error(`fail ${STORY}.${id}: ${err?.message || String(err)}`);
    }
  }
  process.exit(failed ? 1 : 0);
}

const run = CHECKS[scenario];
if (!run) {
  console.error(`fail: unknown scenario ${STORY}.${scenario}`);
  process.exit(2);
}
try {
  const detail = await run();
  console.log(`pass ${story}.${scenario}: ${detail}`);
} catch (err) {
  console.error(`fail ${story}.${scenario}: ${err?.message || String(err)}`);
  process.exit(1);
}