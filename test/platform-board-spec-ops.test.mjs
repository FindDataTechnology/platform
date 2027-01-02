// 13 条 builtin/layer 平台看板：spec 带真实 ability op widget，op 有真实 provider，
// 无本机数据源的平台页如实报 SOURCE_UNAVAILABLE（不画 0）。
import test from "node:test";
import assert from "node:assert/strict";
import { BUILTIN_DASHBOARDS } from "../facet/dashboard-catalog.js";
import { buildCapabilityRegistry } from "../facet/capability-registry.js";
import { BOARD_ABILITY, BOARD_WIDGETS, PLATFORM_PAGE_BOARDS, platformBoardSpec } from "../lib/platform-board-spec.js";
import { boardSkillOps } from "../lib/board-ops.js";
import { createOpsService } from "../lib/ops-service.js";
import { validateWorkbenchSpec, workbenchAbilities } from "../packages/facet-components/src/workbench/spec.mjs";

const registry = buildCapabilityRegistry({ builtins: BUILTIN_DASHBOARDS });
const boards = registry.capabilities.dashboards.filter((d) => d.source === "builtin" || d.source === "layer");
const providers = {
  ...boardSkillOps({}),
  // builtin:fleet 的 widget 走 tide-ops-capability 的 ops.board.* 读 op（由 ops service 提供）；
  // 用空账本桩只需证明 provider 已接线、答案诚实（empty/ok:false 带原因，不画 0）。
  ...createOpsService({ query: async () => ({ rows: [] }), exec: async () => ({ rows: [] }) }).providers(),
};

function dataWidgets(spec) {
  return spec.groups.flatMap((g) => g.widgets).filter((w) => w.static !== true && w.ability && w.op);
}

test("every platform board spec validates and declares its abilities", () => {
  assert.equal(boards.length, 13);
  for (const board of boards) {
    const result = validateWorkbenchSpec(board.spec);
    assert.equal(result.ok, true, `${board.key}: ${JSON.stringify(result.errors)}`);
    const declared = workbenchAbilities(board.spec);
    for (const ability of declared) assert.ok(ability, `${board.key} ability ${ability}`);
  }
});

test("13 data boards bind real ops; no board falls back to the platform-page stub", () => {
  const dataBoards = boards.filter((b) => BOARD_WIDGETS[b.key]);
  const pageBoards = boards.filter((b) => PLATFORM_PAGE_BOARDS.includes(b.key));
  // knowledge 是最后一条脱离 platform.external 的看板：本地 PG 有 main.knowledge_*
  // 主结构，表在而内容未导入属于 empty（带原因），不该再报"没有数据源"。
  assert.equal(dataBoards.length, 13);
  assert.equal(pageBoards.length, 0);
  assert.equal(dataBoards.length, boards.length);

  for (const board of dataBoards) {
    const widgets = dataWidgets(board.spec);
    assert.ok(widgets.length >= 1, `${board.key} has data widgets`);
    for (const widget of widgets) {
      assert.equal(widget.ability, BOARD_ABILITY[board.key], `${board.key} widget ability`);
      assert.ok(providers[`${widget.ability}/${widget.op}`], `${board.key} provider ${widget.ability}/${widget.op}`);
    }
  }
  for (const board of pageBoards) {
    const widgets = dataWidgets(board.spec);
    assert.equal(widgets.length, 1, `${board.key} one external widget`);
    assert.equal(widgets[0].ability, "facet-platform-page");
    assert.equal(widgets[0].op, "platform.external");
  }
  // 知识看板必须绑真读面，且 op 里没有 platform.external。
  const knowledge = boards.find((b) => b.key === "layer:knowledge:knowledge-workbench");
  assert.equal(BOARD_ABILITY[knowledge.key], "facet-knowledge-base");
  assert.deepEqual(
    dataWidgets(knowledge.spec).map((w) => w.op).sort(),
    ["knowledge.pages", "knowledge.recent", "knowledge.sources"],
  );
});

test("every wired op answers success / honest-empty / honest-error — never a fabricated zero", async () => {
  const seen = new Set();
  for (const board of boards) {
    for (const widget of dataWidgets(board.spec)) {
      const key = `${widget.ability}/${widget.op}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const out = await providers[key]({ args: widget.args, now: () => "2026-12-31T00:00:00.000Z" });
      assert.ok(out && typeof out === "object", `${key} returned nothing`);
      if (out.ok === false) {
        assert.ok(typeof out.reason === "string" && out.reason.length > 0, `${key} error needs a reason`);
        assert.ok(typeof out.code === "string", `${key} error needs a code`);
        continue;
      }
      if (out.empty === true) {
        assert.ok(typeof out.reason === "string" && out.reason.length > 0, `${key} empty needs a reason`);
        continue;
      }
      assert.ok(out.data !== undefined && out.data !== null, `${key} success has data`);
      assert.ok(Array.isArray(out.sources) && out.sources.length > 0, `${key} success declares sources`);
    }
  }
  assert.ok(seen.size >= 14, `exercised ${seen.size} ops`);
});

test("the platform.external stub still names the page (kept for future external boards)", async () => {
  // 现在没有看板用它，但保留这条 op：将来真有平台页承载的看板时，它仍会如实
  // 报"没有本地数据源"并点名页面，而不是画一个 0。
  const out = await providers["facet-platform-page/platform.external"]({ args: { page: "http://127.0.0.1:8123/knowledge" } });
  assert.equal(out.ok, false);
  assert.equal(out.code, "SOURCE_UNAVAILABLE");
  assert.match(out.reason, /127\.0\.0\.1:8123\/knowledge/);
});

test("rbac.policies without a store is an error, never 0 policies", async () => {
  const out = await providers["facet-rbac-console/rbac.policies"]({});
  assert.equal(out.ok, false);
  assert.equal(out.code, "RBAC_STORE_UNAVAILABLE");
  const withStore = boardSkillOps({ query: async () => ({ rows: [{ id: "p1", principal_kind: "agent", principal_id: "a1", resource: "dashboard:builtin:observability", actions: ["dashboard.read"], effect: "allow", mode: "enforce", created_at: "2026-12-30T00:00:00Z", revoked_at: null }] }) });
  const ok = await withStore["facet-rbac-console/rbac.policies"]({});
  assert.equal(Array.isArray(ok.data), true);
  assert.equal(ok.data.length, 1);
});

test("platformBoardSpec keeps the original route in sources, embeds nothing, and works without href", () => {
  const spec = platformBoardSpec({ key: "layer:knowledge:knowledge-workbench", id: "layer-knowledge-x", title: "知库", description: "d", href: "http://127.0.0.1:8123/knowledge", kind: "external" });
  assert.equal(validateWorkbenchSpec(spec).ok, true);
  assert.equal(spec.groups.flatMap((g) => g.widgets).find((w) => w.type === "iframe"), undefined, "no iframe widget");
  assert.equal(spec.sources.page, "http://127.0.0.1:8123/knowledge");
  const noHref = platformBoardSpec({ key: "builtin:observability", id: "x", title: "X", description: "" });
  assert.equal(validateWorkbenchSpec(noHref).ok, true);
  assert.deepEqual(noHref.sources, {}, "no href, no declared source");
});
