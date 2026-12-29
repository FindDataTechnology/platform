#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario or --all；无参被单元分片收集不算失败
// artifact-studio 故事场景判据（product-blueprints/artifact-studio.yaml）：
//   us-as-reviewable-artifact:
//     A1 —— 含看板面板的产物在评审读面带每块面板的取数时间；刷新后仍为旧数据的面板标「陈旧」并保留真实旧取数时间
//     A2 —— 面板快照无取数时间时明示「时间未知」，不留空白冒充新鲜
//   us-as-draft-then-publish:
//     A1 —— 一件已发布的产物连续改草稿若干次但不发布：线上版本不变，草稿可预览
//     A2 —— 草稿结构不合服务端 spec 时尝试发布：发布被拒并指出不合规字段，线上保持旧版
// 真跑仓内实现：facet/artifact-routes.js 的 /api/artifacts* 路由处理器 + lib/artifact-ledger.js 的
// 面板新鲜度核心（artifact-panel-freshness/1）、服务端 spec 门禁（artifact-spec/1）与草稿/线上分离，
// 以及 facet/web/public/artifacts.html 的面板卡接线；不触网、不依赖外部 PG。
// 判据不成立时具名 FAIL 非零退出，不放绿。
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
const UI_FILE = path.join(ROOT, "facet", "web", "public", "artifacts.html");

const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : null;
};
const story = arg("story");
const scenario = arg("scenario");
const all = process.argv.includes("--all");
if (!story && !all) {
  console.log("usage: --story us-as-reviewable-artifact|us-as-draft-then-publish --scenario A1|A2 | --all（acceptance 探针，无参即空跑）");
  process.exit(0);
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

async function checkDraftA1() {
  const { app } = setup();
  const onlineV1 = JSON.stringify({ panels: [{ id: "p1", title: "收入" }] });
  const draftV2 = JSON.stringify({ panels: [{ id: "p1", title: "收入 v2" }] });
  const draftV3 = JSON.stringify({ panels: [{ id: "p1", title: "收入 v3" }] });

  let res = await app.call("POST", "/api/artifacts", {
    body: { id: "art-draft-a1", title: "收入看板", kind: "dashboard", content: onlineV1 },
  });
  must(res.statusCode === 201, `登记产物失败：HTTP ${res.statusCode} ${JSON.stringify(res.body)}`);
  must(res.body.artifact?.status === "draft" && res.body.artifact?.revision === 1, `新产物应为 draft r1：${JSON.stringify(res.body.artifact && { status: res.body.artifact.status, revision: res.body.artifact.revision })}`);

  res = await app.call("POST", "/api/artifacts/:artifactId/reviews", {
    params: { artifactId: "art-draft-a1" },
    body: { decision: "approve", note: "初版通过" },
  });
  must(res.statusCode === 200, `初版评审失败：HTTP ${res.statusCode} ${JSON.stringify(res.body)}`);

  res = await app.call("POST", "/api/artifacts/:artifactId/publish", {
    params: { artifactId: "art-draft-a1" },
    body: { note: "上线 r1" },
  });
  must(res.statusCode === 200, `初版发布失败：HTTP ${res.statusCode} ${JSON.stringify(res.body)}`);
  must(res.body.published?.version === "r1" && res.body.published?.content === onlineV1, `初版线上快照不对：${JSON.stringify(res.body.published && { version: res.body.published.version })}`);
  must(res.body.hasUnpublishedChanges === false, `初版发布后仍标未发布变更：${res.body.hasUnpublishedChanges}`);

  // 第一次改草稿：revision 前进到 r2，线上仍是 r1 快照。
  res = await app.call("POST", "/api/artifacts", { body: { id: "art-draft-a1", content: draftV2 } });
  must(res.statusCode === 200, `改草稿 v2 失败：HTTP ${res.statusCode} ${JSON.stringify(res.body)}`);
  must(res.body.artifact?.revision === 2 && res.body.artifact?.status === "draft", `草稿 v2 状态不对：${JSON.stringify(res.body.artifact && { status: res.body.artifact.status, revision: res.body.artifact.revision })}`);
  must(res.body.hasUnpublishedChanges === true, "改草稿 v2 后未标记有未发布变更");
  must(res.body.artifact?.publishedVersion === "r1", `草稿 v2 后 publishedVersion=${res.body.artifact?.publishedVersion}（应 r1）`);
  must(res.body.published?.version === "r1" && res.body.published?.content === onlineV1, "改草稿 v2 污染了线上版本");
  must(res.body.artifact?.publishGate?.reason === "ARTIFACT_APPROVAL_REQUIRED", `草稿 v2 应因缺当前 revision 评审被门禁挡住：${JSON.stringify(res.body.artifact?.publishGate)}`);

  // 第二次改草稿：revision 前进到 r3，线上仍是 r1 快照（改若干次都不发布）。
  res = await app.call("POST", "/api/artifacts", { body: { id: "art-draft-a1", content: draftV3 } });
  must(res.statusCode === 200, `改草稿 v3 失败：HTTP ${res.statusCode} ${JSON.stringify(res.body)}`);
  must(res.body.artifact?.revision === 3 && res.body.artifact?.status === "draft", `草稿 v3 状态不对：${JSON.stringify(res.body.artifact && { status: res.body.artifact.status, revision: res.body.artifact.revision })}`);
  must(res.body.published?.version === "r1" && res.body.published?.content === onlineV1, "改草稿 v3 污染了线上版本");

  // 草稿端点可预览最新工作副本；线上端点保持旧版。
  res = await app.call("GET", "/api/artifacts/:artifactId/draft", { params: { artifactId: "art-draft-a1" } });
  must(res.statusCode === 200, `草稿预览失败：HTTP ${res.statusCode}`);
  must(res.body.previewable === true, `草稿端点 previewable=${res.body.previewable}（应 true）`);
  must(res.body.draft?.revision === 3 && res.body.draft?.content === draftV3, "草稿预览未返回最新 r3 草稿内容");
  must(res.body.publishedVersion === "r1" && res.body.hasUnpublishedChanges === true, `草稿预览未同时带线上 r1 与未发布标记：${JSON.stringify({ publishedVersion: res.body.publishedVersion, hasUnpublishedChanges: res.body.hasUnpublishedChanges })}`);

  res = await app.call("GET", "/api/artifacts/:artifactId/published", { params: { artifactId: "art-draft-a1" } });
  must(res.statusCode === 200, `线上版本读面失败：HTTP ${res.statusCode}`);
  must(res.body.published?.version === "r1" && res.body.published?.content === onlineV1, "线上版本端点被草稿改动改写");

  res = await app.call("GET", "/api/artifacts/:artifactId", { params: { artifactId: "art-draft-a1" } });
  must(res.statusCode === 200, `详情读面失败：HTTP ${res.statusCode}`);
  must(res.body.draft?.revision === 3 && res.body.draft?.content === draftV3, "详情草稿不是最新 r3");
  must(res.body.published?.version === "r1" && res.body.published?.content === onlineV1, "详情线上版本不是旧版 r1");
  must(res.body.hasUnpublishedChanges === true, "详情未标记有未发布变更");

  res = await app.call("GET", "/api/artifacts", { query: {} });
  must(res.statusCode === 200, `列表读面失败：HTTP ${res.statusCode}`);
  const listed = res.body.artifacts?.find((a) => a.id === "art-draft-a1");
  must(listed && listed.revision === 3 && listed.publishedVersion === "r1" && listed.hasUnpublishedChanges === true, `列表读面草稿/线上版本不对：${JSON.stringify(listed && { revision: listed.revision, publishedVersion: listed.publishedVersion, hasUnpublishedChanges: listed.hasUnpublishedChanges })}`);

  // 发布是显式一步：当前 revision 通过评审后再显式发布，线上才推进到 r3。
  res = await app.call("POST", "/api/artifacts/:artifactId/reviews", {
    params: { artifactId: "art-draft-a1" },
    body: { decision: "approve", note: "r3 通过" },
  });
  must(res.statusCode === 200, `r3 评审失败：HTTP ${res.statusCode} ${JSON.stringify(res.body)}`);
  res = await app.call("POST", "/api/artifacts/:artifactId/publish", { params: { artifactId: "art-draft-a1" }, body: {} });
  must(res.statusCode === 200, `r3 显式发布失败：HTTP ${res.statusCode} ${JSON.stringify(res.body)}`);
  must(res.body.published?.version === "r3" && res.body.published?.content === draftV3, "显式发布后线上未推进到 r3");
  must(res.body.hasUnpublishedChanges === false, "显式发布后仍标未发布变更");

  return "已发布 r1 产物连续两次改草稿（r2/r3）不发布：线上版本始终 r1 且内容不变，草稿预览返回最新 r3（previewable=true），详情/列表/线上端点一致；旧审批失效，显式 approve+publish 才把线上推进到 r3";
}

async function checkDraftA2() {
  const { app } = setup();
  const validV1 = JSON.stringify({ panels: [{ id: "p1", title: "收入" }] });
  const invalidV2 = JSON.stringify({ panels: [{ id: "p2" }] });
  const fixedV3 = JSON.stringify({ panels: [{ id: "p2", title: "订单" }] });

  let res = await app.call("POST", "/api/artifacts", {
    body: { id: "art-draft-a2", title: "经营看板", kind: "dashboard", content: validV1 },
  });
  must(res.statusCode === 201, `登记产物失败：HTTP ${res.statusCode} ${JSON.stringify(res.body)}`);
  res = await app.call("POST", "/api/artifacts/:artifactId/reviews", {
    params: { artifactId: "art-draft-a2" },
    body: { decision: "approve" },
  });
  must(res.statusCode === 200, `初版评审失败：HTTP ${res.statusCode} ${JSON.stringify(res.body)}`);
  res = await app.call("POST", "/api/artifacts/:artifactId/publish", { params: { artifactId: "art-draft-a2" }, body: {} });
  must(res.statusCode === 200, `初版发布失败：HTTP ${res.statusCode} ${JSON.stringify(res.body)}`);
  must(res.body.published?.version === "r1" && res.body.published?.content === validV1, "初版线上快照不对");

  // 结构不合服务端 spec 的草稿可以自由保存（草稿随便改），但 publishGate 立即指出不合规字段。
  res = await app.call("POST", "/api/artifacts", { body: { id: "art-draft-a2", content: invalidV2 } });
  must(res.statusCode === 200, `不合规草稿应可保存：HTTP ${res.statusCode} ${JSON.stringify(res.body)}`);
  must(res.body.artifact?.revision === 2 && res.body.artifact?.status === "draft", "不合规草稿保存后应为 draft r2");
  must(res.body.artifact?.publishGate?.reason === "ARTIFACT_SPEC_INVALID", `不合规草稿 publishGate.reason=${res.body.artifact?.publishGate?.reason}（应 ARTIFACT_SPEC_INVALID）`);
  must(Array.isArray(res.body.artifact?.publishGate?.fields) && res.body.artifact.publishGate.fields.includes("content.panels[0].title"), `publishGate 未指出不合规字段 content.panels[0].title：${JSON.stringify(res.body.artifact?.publishGate?.fields)}`);

  const assertSpecRejected = (body, label) => {
    must(body?.ok === false && body?.error === "ARTIFACT_SPEC_INVALID", `${label} 未以 ARTIFACT_SPEC_INVALID 拒绝：${JSON.stringify({ ok: body?.ok, error: body?.error })}`);
    must(Array.isArray(body.fields) && body.fields.includes("content.panels[0].title"), `${label} 未指出不合规字段 content.panels[0].title：${JSON.stringify(body.fields)}`);
    must(
      Array.isArray(body.errors) && body.errors.some((e) => e.field === "content.panels[0].title" && e.code === "ARTIFACT_SPEC_FIELD_REQUIRED"),
      `${label} 缺字段级错误说明：${JSON.stringify(body.errors)}`,
    );
  };

  // 尝试发布：被拒并指出不合规字段，线上保持旧版 r1。
  res = await app.call("POST", "/api/artifacts/:artifactId/publish", { params: { artifactId: "art-draft-a2" }, body: {} });
  must(res.statusCode === 400, `不合规草稿发布应拒绝 400，收到 ${res.statusCode} ${JSON.stringify(res.body)}`);
  assertSpecRejected(res.body, "发布（未评审）");

  res = await app.call("GET", "/api/artifacts/:artifactId/published", { params: { artifactId: "art-draft-a2" } });
  must(res.statusCode === 200, `线上版本读面失败：HTTP ${res.statusCode}`);
  must(res.body.published?.version === "r1" && res.body.published?.content === validV1, "被拒发布污染了线上版本");

  // 即使当前 revision 通过评审，spec 门禁仍拒绝，线上仍是旧版。
  res = await app.call("POST", "/api/artifacts/:artifactId/reviews", { params: { artifactId: "art-draft-a2" }, body: { decision: "approve" } });
  must(res.statusCode === 200, `不合规草稿评审失败：HTTP ${res.statusCode} ${JSON.stringify(res.body)}`);
  res = await app.call("POST", "/api/artifacts/:artifactId/publish", { params: { artifactId: "art-draft-a2" }, body: {} });
  must(res.statusCode === 400, `已评审但不合规草稿发布应拒绝 400，收到 ${res.statusCode}`);
  assertSpecRejected(res.body, "发布（已评审）");

  res = await app.call("GET", "/api/artifacts/:artifactId", { params: { artifactId: "art-draft-a2" } });
  must(res.statusCode === 200, `详情读面失败：HTTP ${res.statusCode}`);
  must(res.body.published?.version === "r1" && res.body.published?.content === validV1, "发布被拒后详情线上版本不是旧版 r1");
  must(res.body.draft?.revision === 2 && res.body.hasUnpublishedChanges === true, "发布被拒后草稿/未发布标记不对");

  // 修正草稿结构后，重新评审 + 显式发布成功，线上推进到 r3。
  res = await app.call("POST", "/api/artifacts", { body: { id: "art-draft-a2", content: fixedV3 } });
  must(res.statusCode === 200, `修正草稿失败：HTTP ${res.statusCode} ${JSON.stringify(res.body)}`);
  must(res.body.artifact?.revision === 3, `修正草稿后 revision=${res.body.artifact?.revision}（应 3）`);
  must(res.body.artifact?.publishGate?.reason === "ARTIFACT_APPROVAL_REQUIRED", `修正后应只缺当前 revision 评审：${JSON.stringify(res.body.artifact?.publishGate)}`);
  res = await app.call("POST", "/api/artifacts/:artifactId/reviews", { params: { artifactId: "art-draft-a2" }, body: { decision: "approve" } });
  must(res.statusCode === 200, `修正版评审失败：HTTP ${res.statusCode} ${JSON.stringify(res.body)}`);
  res = await app.call("POST", "/api/artifacts/:artifactId/publish", { params: { artifactId: "art-draft-a2" }, body: {} });
  must(res.statusCode === 200, `修正版发布失败：HTTP ${res.statusCode} ${JSON.stringify(res.body)}`);
  must(res.body.published?.version === "r3" && res.body.published?.content === fixedV3, "修正版发布后线上未推进到 r3");
  must(res.body.hasUnpublishedChanges === false, "修正版发布后仍标未发布变更");

  return "不合规草稿（缺 title 的面板）可自由保存但 publishGate=ARTIFACT_SPEC_INVALID 并指出 content.panels[0].title；尝试发布（无论是否已评审）均 400 拒绝且带字段级 errors，线上始终 r1；修正结构后重新评审+发布才推进到 r3";
}

const CHECKS = {
  "us-as-reviewable-artifact": { A1: checkA1, A2: checkA2 },
  "us-as-draft-then-publish": { A1: checkDraftA1, A2: checkDraftA2 },
};

if (all) {
  let failed = 0;
  for (const [storyId, checks] of Object.entries(CHECKS)) {
    for (const [id, run] of Object.entries(checks)) {
      try {
        const detail = await run();
        console.log(`pass ${storyId}.${id}: ${detail}`);
      } catch (err) {
        failed += 1;
        console.error(`fail ${storyId}.${id}: ${err?.message || String(err)}`);
      }
    }
  }
  process.exit(failed ? 1 : 0);
}

const storyChecks = CHECKS[story];
if (!storyChecks) {
  console.error(`fail: unknown story ${story}`);
  process.exit(2);
}
const run = storyChecks[scenario];
if (!run) {
  console.error(`fail: unknown scenario ${story}.${scenario}`);
  process.exit(2);
}
try {
  const detail = await run();
  console.log(`pass ${story}.${scenario}: ${detail}`);
} catch (err) {
  console.error(`fail ${story}.${scenario}: ${err?.message || String(err)}`);
  process.exit(1);
}