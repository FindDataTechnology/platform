// ── 我的功能集 IA 的纯投影判据（add-facet-pack-dashboard-ia 1.2）──────────────
//
//   node --test test/facet-pack-dashboard-ia.test.mjs
//
// 前端 IA 的四条判据在这里判红：
//   1. 声明 dashboard 才给 openHref，未声明无死按钮（openHref=null ⇒ 不渲染控件）
//   2. 未知 view 回落 market，地址不被改写（纯函数只认字面量）
//   3. 空态 / 未就绪 / 错误态分流，ok:false 绝不伪装成 0 条
//   4. sources / sampledAt 如实带出，面板可显示
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  packsViewOf,
  rowsOf,
  mypacksStateOf,
  mypacksErrorReason,
  MYPACKS_VIEW_HASH,
  LEGACY_MYPACKS_VIEW_HASH,
  PACKS_MARKET_VIEW_HASH,
  MINE_CHARTS_VIEW_HASH,
  DASHBOARD_OPEN_BASE,
} from "../facet/web/src/my-packs-model.ts";

// ── packsViewOf: `#/packs?view=mine` 子视图 ────────────────────────────────

test("packsViewOf: view=mine 落到 mine 子视图", () => {
  assert.equal(packsViewOf("#/packs?view=mine"), "mine");
});

test("packsViewOf: 无 query / 缺省 view 落到 market", () => {
  assert.equal(packsViewOf("#/packs"), "market");
  assert.equal(packsViewOf("#/packs?other=1"), "market");
  assert.equal(packsViewOf("#/packs?view="), "market");
});

test("packsViewOf: 未知 view 回落 market（不空白、不改写地址）", () => {
  assert.equal(packsViewOf("#/packs?view=does-not-exist"), "market");
  assert.equal(packsViewOf("#/packs?view=MINE"), "market");
  assert.equal(packsViewOf("#/packs?view=mine&x=1"), "mine");
});

test("packsViewOf: 非 packs 路径一律 market", () => {
  assert.equal(packsViewOf("#/mine"), "market");
  assert.equal(packsViewOf("#/packs/my-pack"), "market");
  assert.equal(packsViewOf(""), "market");
  assert.equal(packsViewOf(null), "market");
});

test("packsViewOf: 旧 #/mypacks 深链兼容落到 mine，不落回 intro/market", () => {
  assert.equal(LEGACY_MYPACKS_VIEW_HASH, "#/mypacks");
  assert.equal(packsViewOf(LEGACY_MYPACKS_VIEW_HASH), "mine");
  assert.equal(packsViewOf("#/mypacks"), "mine");
  assert.equal(packsViewOf("#/mypacks?x=1"), "market");
});

// ── 深链契约：壳层各面从 my-packs-model 取 hash，不手写副本 ────────────────

test("packsViewOf: 壳层深链常量路由到对应子视图（常量即判据）", () => {
  assert.equal(packsViewOf(MYPACKS_VIEW_HASH), "mine");
  assert.equal(packsViewOf(PACKS_MARKET_VIEW_HASH), "market");
  // 壹座图表面不是「我的功能集」子视图，只能落到 market 子视图。
  assert.equal(packsViewOf(MINE_CHARTS_VIEW_HASH), "market");
});

test("packsViewOf: 手写的漂移深链不落 mine（红-绿守卫）", () => {
  assert.equal(packsViewOf("#/packs/"), "market");
  assert.equal(packsViewOf("#/packs?view=MINE"), "market");
  assert.equal(packsViewOf("#/packs?view"), "market");
  assert.equal(packsViewOf("#/pack?view=mine"), "market");
});

// ── rowsOf: 声明才有入口、无死按钮 ─────────────────────────────────────────

test("rowsOf: 声明 dashboard 的 pack 给徽标与打开链接", () => {
  const rows = rowsOf({
    ok: true,
    packs: [
      { packId: "p1", name: "With Board", version: 3, source: "market", manifest: { dashboard: { entry: "index.html", title: "Board" } } },
    ],
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].packId, "p1");
  assert.equal(rows[0].name, "With Board");
  assert.equal(rows[0].version, 3);
  assert.equal(rows[0].source, "market");
  assert.equal(rows[0].hasDashboard, true);
  assert.equal(rows[0].openHref, "/api/pack-dashboard/p1/");
});

test("rowsOf: 未声明 dashboard 的 pack 出现但无打开入口（无死按钮）", () => {
  const rows = rowsOf({
    ok: true,
    packs: [{ packId: "p2", name: "No Board", version: 1, manifest: { name: "No Board" } }],
  });
  assert.equal(rows.length, 1, "行仍在：名称/版本/来源可见");
  assert.equal(rows[0].hasDashboard, false);
  assert.equal(rows[0].openHref, null, "null ⇒ 组件不渲染任何同名控件，含 disabled 占位");
});

test("rowsOf: dashboard 段非对象（字符串/null）不算声明", () => {
  const rows = rowsOf({
    ok: true,
    packs: [
      { packId: "a", name: "A", version: 1, manifest: { dashboard: "index.html" } },
      { packId: "b", name: "B", version: 1, manifest: { dashboard: null } },
      { packId: "c", name: "C", version: 1, manifest: undefined },
    ],
  });
  assert.deepEqual(rows.map((r) => r.hasDashboard), [false, false, false]);
  assert.ok(rows.every((r) => r.openHref === null));
});

test("rowsOf: 空数组 dashboard 不算声明（无死链接）", () => {
  // `typeof [] === "object"`：宿主 normalisePacks 只校验 manifest 本体是对象，
  // dashboard 段写成 [] 时仍会透传；若不挡住就会渲染一个指向不存在看板的入口。
  const rows = rowsOf({
    ok: true,
    packs: [
      { packId: "arr", name: "Empty Array", version: 1, manifest: { dashboard: [] } },
      { packId: "obj", name: "Real Board", version: 1, manifest: { dashboard: { entry: "index.html" } } },
    ],
  });
  assert.deepEqual(rows.map((r) => r.hasDashboard), [false, true]);
  assert.equal(rows[0].openHref, null, "[] 不是 dashboard 声明，不能给打开入口");
  assert.equal(rows[1].openHref, "/api/pack-dashboard/obj/");
});

test("rowsOf: 空/空白 packId 即使声明 dashboard 也不给入口（无死链接）", () => {
  // 宿主 normalisePacks 只校验 manifest，不校验 packId；空白 id 拼出的
  // /api/pack-dashboard// 不存在，给了它就是一个指向 404 的死动作。
  const rows = rowsOf({
    ok: true,
    packs: [
      { packId: "", name: "No Id", version: 1, manifest: { dashboard: { entry: "index.html" } } },
      { packId: "   ", name: "Blank Id", version: 1, manifest: { dashboard: {} } },
      { packId: "ok", name: "Good", version: 1, manifest: { dashboard: {} } },
    ],
  });
  assert.deepEqual(rows.map((r) => r.hasDashboard), [false, false, true]);
  assert.equal(rows[0].openHref, null);
  assert.equal(rows[1].openHref, null);
  assert.equal(rows[2].openHref, "/api/pack-dashboard/ok/");
});

test("rowsOf: packId 走 encodeURIComponent，避免路径注入", () => {
  const rows = rowsOf({
    ok: true,
    packs: [{ packId: "a/b?c", name: "Odd", version: 1, manifest: { dashboard: {} } }],
  });
  assert.equal(rows[0].openHref, "/api/pack-dashboard/a%2Fb%3Fc/");
});

test("rowsOf: 空/坏载荷不抛错", () => {
  assert.deepEqual(rowsOf(null), []);
  assert.deepEqual(rowsOf(undefined), []);
  assert.deepEqual(rowsOf({ ok: true }), []);
  assert.deepEqual(rowsOf({ ok: true, packs: {} }), []);
});

test("rowsOf: 打开看板 URL 走 DASHBOARD_OPEN_BASE 前缀且编码 packId", () => {
  const rows = rowsOf({
    ok: true,
    packs: [{ packId: "p1", manifest: { dashboard: { entry: "index.html" } } }],
  });
  assert.equal(rows[0].openHref, `${DASHBOARD_OPEN_BASE}${encodeURIComponent(rows[0].packId)}/`);
  assert.equal(rows[0].openHref, "/api/pack-dashboard/p1/");
});

// ── mypacksStateOf: 空 / 未就绪 / 错误 / 有行分流 ──────────────────────────

test("mypacksStateOf: payload 未到 = loading", () => {
  assert.equal(mypacksStateOf(null).kind, "loading");
  assert.equal(mypacksStateOf(undefined).kind, "loading");
});

test("mypacksStateOf: ok:false 是错误态，带 reason，不伪装成空台账", () => {
  const state = mypacksStateOf({
    ok: false,
    error: { reason: "installed_packs_unreadable" },
    sources: ["installed_packs"],
    sampledAt: "2026-12-13T00:00:00.000Z",
  });
  assert.equal(state.kind, "error");
  if (state.kind === "error") {
    assert.equal(state.reason, "installed_packs_unreadable");
    assert.deepEqual(state.sources, ["installed_packs"]);
    assert.equal(state.sampledAt, "2026-12-13T00:00:00.000Z");
  }
  assert.notEqual(state.kind, "empty");
});

test("mypacksStateOf: store_not_ready 与空台账可区分", () => {
  const notReady = mypacksStateOf({
    ok: true,
    packs: [],
    store: { reason: "store_not_ready" },
  });
  const empty = mypacksStateOf({ ok: true, packs: [] });
  assert.equal(notReady.kind, "not-ready");
  assert.equal(empty.kind, "empty");
  if (notReady.kind === "not-ready") assert.equal(notReady.reason, "store_not_ready");
});

test("mypacksStateOf: 有行 = ok，携带投影后的行", () => {
  const state = mypacksStateOf({
    ok: true,
    sources: ["installed_packs"],
    sampledAt: "t1",
    packs: [
      { packId: "p1", name: "A", version: 1, manifest: { dashboard: { entry: "i.html" } } },
    ],
  });
  assert.equal(state.kind, "ok");
  if (state.kind === "ok") {
    assert.equal(state.rows.length, 1);
    assert.equal(state.rows[0].openHref, "/api/pack-dashboard/p1/");
    assert.deepEqual(state.sources, ["installed_packs"]);
    assert.equal(state.sampledAt, "t1");
  }
});

test("mypacksStateOf: 来源与采样时间在所有非 loading 态如实带出", () => {
  const sources = ["installed_packs"];
  const sampledAt = "2026-12-13T12:34:56.000Z";
  for (const payload of [
    { ok: true, packs: [], sources, sampledAt },
    { ok: true, packs: [], store: { reason: "store_not_ready" }, sources, sampledAt },
    { ok: false, error: { reason: "installed_packs_unreadable" }, sources, sampledAt },
  ]) {
    const state = mypacksStateOf(payload);
    assert.notEqual(state.kind, "loading");
    if (state.kind !== "loading") {
      assert.deepEqual(state.sources, sources);
      assert.equal(state.sampledAt, sampledAt);
    }
  }
});

// ── mypacksErrorReason: 401 不伪装成「读面不可达」 ─────────────────────────
test("mypacksErrorReason: 401 是需登录，其它失败才是端点不可达", () => {
  assert.equal(mypacksErrorReason(401), "authentication_required");
  assert.equal(mypacksErrorReason(500), "mypacks_endpoint_unreachable");
  assert.equal(mypacksErrorReason(404), "mypacks_endpoint_unreachable");
  assert.equal(mypacksErrorReason(0), "mypacks_endpoint_unreachable");
});

test("mypacksErrorReason: 送进 mypacksStateOf 后仍是不可混淆的错误态", () => {
  const state = mypacksStateOf({ ok: false, error: { reason: mypacksErrorReason(401) } });
  assert.equal(state.kind, "error");
  if (state.kind === "error") assert.equal(state.reason, "authentication_required");
  assert.notEqual(state.kind, "empty");
});

// ── 调用点接线：.tsx 真的用了模型，而不是第二套副本 ───────────────────────
//
// 上面 20 条只测纯投影；壳层若把入口/面板/互链删掉，纯函数测试全绿也看不见。
// 这里读壳层源码，先去掉注释再断（注释会喂饱 includes 型判据，见「grep 判据
// 会被注释喂饱」），钉住 spec 里「账号入口 / 深链同一子视图 / 面板四态 /
// 两种看板互链」的真实接线。

/** 去注释但保留字符串字面量：`//` 在 URL 里、`#` 在文案里都不算注释。 */
function stripComments(src) {
  let out = "";
  for (let i = 0; i < src.length; i++) {
    const c = src[i], n = src[i + 1];
    if (c === "/" && n === "/") {
      while (i < src.length && src[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && n === "*") {
      i += 2;
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) i++;
      i++;
    } else if (c === '"' || c === "'" || c === "`") {
      const q = c;
      out += c;
      while (++i < src.length) {
        out += src[i];
        if (src[i] === "\\") { out += src[++i] ?? ""; continue; }
        if (src[i] === q) break;
      }
    } else out += c;
  }
  return out;
}

const squeeze = (s) => s.replace(/\s+/g, " ");
function code(rel) {
  return stripComments(readFileSync(new URL(`../facet/web/src/${rel}`, import.meta.url), "utf8"));
}
function uses(src, needle, file) {
  assert.ok(squeeze(src).includes(squeeze(needle)), `${file} 缺调用点: ${needle}`);
}
function usesNot(src, needle, file) {
  assert.ok(!squeeze(src).includes(squeeze(needle)), `${file} 不应再手写: ${needle}`);
}

const app = code("App.tsx");
const panel = code("MyPacksPanel.tsx");
const dash = code("DashboardSection.tsx");
const mine = code("MineView.tsx");

test("调用点: App 在初始化与 hashchange 同一处从 hash 派生 packsView", () => {
  uses(app, "useState<PacksView>(() => packsViewOf(window.location.hash))", "App.tsx");
  uses(app, "setPacksView(packsViewOf(hash))", "App.tsx");
  // 身份就绪后重派生：匿名深链在 Whoami 之后仍落到 mine 子视图。
  uses(app, "setPacksView(packsViewOf(window.location.hash))", "App.tsx");
});

test("调用点: 账号控件有 mypacks 入口且写深链常量", () => {
  uses(app, '["mypacks", t("facetShell.account.mypacks")]', "App.tsx");
  uses(app, 'if (id === "mypacks")', "App.tsx");
  uses(app, "window.location.hash = MYPACKS_VIEW_HASH", "App.tsx");
  // 视图切换器的 mine 页签同一条深链、选中态由 packsView 决定。
  uses(app, 'data-testid="facet-packs-view-mine"', "App.tsx");
  uses(app, 'aria-current={packsView === "mine" ? "page" : undefined}', "App.tsx");
});

test("调用点: mine 子视图渲染面板，匿名深链渲染登录引导不空白", () => {
  uses(
    app,
    'packsView === "mine" ? ( user ? ( <div className="space-y-4" data-testid="facet-mypacks-with-cloud"> <MyPacksPanel />',
    "App.tsx",
  );
  uses(app, 'data-testid="facet-mypacks-login"', "App.tsx");
});

test("调用点: 面板四态各用独立 testid，错误带真 reason 且可重试", () => {
  for (const id of ["loading", "error", "not-ready", "empty", "provenance"]) {
    uses(panel, `data-testid="facet-mypacks-${id}"`, "MyPacksPanel.tsx");
  }
  uses(panel, "{ reason: state.reason }", "MyPacksPanel.tsx");
  uses(panel, 'data-testid="facet-mypacks-retry"', "MyPacksPanel.tsx");
});

test("调用点: 打开看板只在 openHref 非空时渲染，新标签且 noreferrer，无死按钮", () => {
  uses(panel, "{row.openHref && (", "MyPacksPanel.tsx");
  uses(panel, "href={row.openHref}", "MyPacksPanel.tsx");
  uses(panel, 'target="_blank"', "MyPacksPanel.tsx");
  uses(panel, 'rel="noreferrer"', "MyPacksPanel.tsx");
  // 未声明 dashboard 的行不渲染任何控件：面板里不应出现 disabled 占位。
  assert.ok(!/\bdisabled\b/.test(panel), "MyPacksPanel.tsx 出现 disabled 占位（死按钮）");
});

test("调用点: 面板行渲染名称/版本/来源与 dashboard 徽标（声明才有徽标）", () => {
  // 未声明 dashboard 的行也必须可见：名称 / 版本 / 来源三件套不由 openHref 门控。
  uses(panel, "{row.name}", "MyPacksPanel.tsx");
  uses(panel, 'v{row.version ?? "—"}', "MyPacksPanel.tsx");
  uses(panel, "row.source ?", "MyPacksPanel.tsx");
  // 徽标只在声明时渲染，testid 带 packId，逐行可判。
  uses(panel, "{row.hasDashboard && (", "MyPacksPanel.tsx");
  uses(panel, "data-testid={`facet-mypacks-badge-${row.packId}`}", "MyPacksPanel.tsx");
});

test("调用点: 来源与采样时间由状态值渲染（四态共用同一 provenance）", () => {
  uses(panel, '{ sources: (sources ?? []).join(", ") || "—" }', "MyPacksPanel.tsx");
  uses(panel, "sampledAt ?", "MyPacksPanel.tsx");
  // 错误态、未就绪、空态、有行四态各渲染一次，空态说明引用同一来源。
  const shared = squeeze(panel).match(/provenance\(state\.sources, state\.sampledAt\)/g) ?? [];
  assert.equal(shared.length, 4, "provenance 应在四态各出现一次");
});

test("调用点: 两种看板不同名且互链，#/mine 图表区挂载在 MineView", () => {
  uses(panel, "href={MINE_CHARTS_VIEW_HASH}", "MyPacksPanel.tsx");
  uses(dash, "href={MYPACKS_VIEW_HASH}", "DashboardSection.tsx");
  uses(mine, "<DashboardSection />", "MineView.tsx");
});

test("调用点: 标题边界 — 两种看板各用各的标题键，不共用同一标题", () => {
  // spec: 两种看板 MUST NOT 共用同一个「我的看板」标题造成歧义（tasks.md 1.2
  // 把「标题边界」列在本卡片）。上面那条只钉互链：任一面借用对方的标题键时
  // 互链仍绿——名字混回一处正是要挡的回归，所以这里单独断键名。
  uses(panel, 't("facetMine.mypacks.title")', "MyPacksPanel.tsx");
  uses(dash, 't("facetMine.dashboards.title")', "DashboardSection.tsx");
  usesNot(panel, 't("facetMine.dashboards.title")', "MyPacksPanel.tsx");
  usesNot(dash, 't("facetMine.mypacks.title")', "DashboardSection.tsx");
});

test("调用点: 深链与托管前缀单一真源，壳层不手写副本", () => {
  for (const [rel, src] of [["App.tsx", app], ["MyPacksPanel.tsx", panel], ["DashboardSection.tsx", dash], ["MineView.tsx", mine]]) {
    usesNot(src, "#/packs?view=mine", rel); // 混进文案/手动拼接就会与模型漂移
    usesNot(src, "/api/pack-dashboard/", rel); // openHref 由 rowsOf 给，壳层不拼
  }
});

// ── 边界反例：严格判等与 totality 承诺的未覆盖分支 ─────────────────────────

test("mypacksStateOf: 缺 ok 字段但有 packs → ok（不被当成错误，ok:false 是严格 ===）", () => {
  // 宿主可能只给 packs 不给 ok；ok 缺失 ≠ ok:false，必须判 ok。
  const state = mypacksStateOf({
    packs: [
      { packId: "p1", name: "A", version: 1, manifest: { dashboard: { entry: "i.html" } } },
    ],
    sources: ["installed_packs"],
    sampledAt: "t1",
  });
  assert.equal(state.kind, "ok");
  if (state.kind === "ok") {
    assert.equal(state.rows.length, 1);
    assert.equal(state.rows[0].openHref, "/api/pack-dashboard/p1/");
  }
});

test("mypacksStateOf: store.reason 空串不触发 not-ready（只有真值才触发）", () => {
  // mypacksStateOf 用 `if (payload.store?.reason)`，空串是 falsy → 走后续分流。
  const state = mypacksStateOf({
    ok: true,
    packs: [],
    store: { reason: "" },
    sources: ["installed_packs"],
    sampledAt: "t1",
  });
  assert.equal(state.kind, "empty"); // 不是 not-ready
});

test("rowsOf: null 元素在数组里不抛错，投影为空行无 openHref（totality 反例）", () => {
  const rows = rowsOf({
    ok: true,
    packs: [null, { packId: "ok", manifest: { dashboard: {} } }],
  });
  assert.equal(rows.length, 2);
  // null 元素 → packId ""、hasDashboard false、openHref null
  assert.equal(rows[0].packId, "");
  assert.equal(rows[0].hasDashboard, false);
  assert.equal(rows[0].openHref, null);
  // 第二个正常
  assert.equal(rows[1].packId, "ok");
  assert.equal(rows[1].hasDashboard, true);
  assert.equal(rows[1].openHref, "/api/pack-dashboard/ok/");
});

test("rowsOf: version 为字符串时按非 number 处理 → null（JSON 载荷可能带字符串版本）", () => {
  const rows = rowsOf({
    ok: true,
    packs: [{ packId: "p1", version: "3", manifest: { dashboard: {} } }],
  });
  assert.equal(rows[0].version, null, "字符串版本不是 number → null，防止渲染脏值");
});

test("rowsOf: source 为 undefined 时显式归 null（payload 可能缺 source）", () => {
  const rows = rowsOf({
    ok: true,
    packs: [{ packId: "p1", manifest: { dashboard: {} } }],
  });
  assert.equal(rows[0].source, null);
});
