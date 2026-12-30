// 12 条 builtin/layer 平台看板：spec 带真实 ability op widget，op 有真实 provider，
// 无本机数据源的平台页如实报 SOURCE_UNAVAILABLE（不画 0）。
import test from "node:test";
import assert from "node:assert/strict";
import { BUILTIN_DASHBOARDS } from "../facet/dashboard-catalog.js";
import { buildCapabilityRegistry } from "../facet/capability-registry.js";
import { BOARD_ABILITY, BOARD_WIDGETS, PLATFORM_PAGE_BOARDS, platformBoardSpec } from "../lib/platform-board-spec.js";
import { boardSkillOps } from "../lib/board-ops.js";
import { validateWorkbenchSpec, workbenchAbilities } from "../packages/facet-components/src/workbench/spec.mjs";

const registry = buildCapabilityRegistry({ builtins: BUILTIN_DASHBOARDS });
const boards = registry.capabilities.dashboards.filter((d) => d.source === "builtin" || d.source === "layer");
const providers = boardSkillOps({});

function dataWidgets(spec) {
  return spec.groups.flatMap((g) => g.widgets).filter((w) => w.static !== true && w.ability && w.op);
}

test("every platform board spec validates and declares its abilities", () => {
  assert.equal(boards.length, 12);
  for (const board of boards) {
    const result = validateWorkbenchSpec(board.spec);
    assert.equal(result.ok, true, `${board.key}: ${JSON.stringify(result.errors)}`);
    const declared = workbenchAbilities(board.spec);
    for (const ability of declared) assert.ok(ability, `${board.key} ability ${ability}`);
  }
});

test("11 data boards bind real ops; 1 platform page declares an honest external source", () => {
  const dataBoards = boards.filter((b) => BOARD_WIDGETS[b.key]);
  const pageBoards = boards.filter((b) => PLATFORM_PAGE_BOARDS.includes(b.key));
  assert.equal(dataBoards.length, 11);
  assert.equal(pageBoards.length, 1);
  assert.equal(dataBoards.length + pageBoards.length, boards.length);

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

test("platform page boards report SOURCE_UNAVAILABLE naming the page", async () => {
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

test("platformBoardSpec keeps the original page as a declared iframe and works without href", () => {
  const spec = platformBoardSpec({ key: "layer:knowledge:knowledge-workbench", id: "layer-knowledge-x", title: "知库", description: "d", href: "http://127.0.0.1:8123/knowledge", kind: "external" });
  assert.equal(validateWorkbenchSpec(spec).ok, true);
  const iframe = spec.groups.flatMap((g) => g.widgets).find((w) => w.type === "iframe");
  assert.equal(iframe.url, "http://127.0.0.1:8123/knowledge");
  assert.equal(spec.sources.page, "http://127.0.0.1:8123/knowledge");
  const noHref = platformBoardSpec({ key: "builtin:observability", id: "x", title: "X", description: "" });
  assert.equal(validateWorkbenchSpec(noHref).ok, true);
});
