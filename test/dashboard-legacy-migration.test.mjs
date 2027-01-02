// add-dashboard-spec-migration 2.2/2.3/2.5：12 条 builtin/layer 手写看板全部由
// workbench-spec/1 整页渲染（数据 widget 绑 ability op）。原手写页不再内嵌为 iframe，
// 只在 spec.sources 里声明为内容源，由宿主渲染成「打开完整页面」外链。
import test from "node:test";
import assert from "node:assert/strict";
import { BUILTIN_DASHBOARDS } from "../facet/dashboard-catalog.js";
import { buildCapabilityRegistry } from "../facet/capability-registry.js";
import { embedUrl, platformBoardSpec } from "../lib/platform-board-spec.js";
import { validateWorkbenchSpec, declaredSourceUrls } from "../packages/facet-components/src/workbench/spec.mjs";

const registry = buildCapabilityRegistry({ builtins: BUILTIN_DASHBOARDS });
const hostAndLayer = registry.capabilities.dashboards.filter((d) => d.source === "builtin" || d.source === "layer");

test("13 builtin/layer boards are all workbench-spec/1 backed with digest", () => {
  // 13 = 原 12 条 + 机队运维看板（builtin:fleet，establish-tide-ops-capability）。
  assert.equal(hostAndLayer.length, 13);
  for (const board of hostAndLayer) {
    assert.equal(board.renderMode, "workbench", `${board.key} renderMode`);
    assert.equal(board.legacy, false, `${board.key} legacy`);
    assert.match(board.specDigest, /^wspec_[0-9a-f]{8}$/, `${board.key} digest`);
    assert.equal(board.specErrors.length, 0, `${board.key} specErrors`);
  }
});

test("every migrated board declares its original route as a source and never embeds it", () => {
  for (const board of hostAndLayer) {
    const widgets = board.spec.groups.flatMap((g) => g.widgets);
    assert.equal(widgets.find((w) => w.type === "iframe"), undefined, `${board.key} must not embed the old page`);
    if (!board.href) {
      // 从来没有独立页面的 spec-only 看板：observability（原手写页已物理下线）
      // 与 fleet（生来就只有 spec，widget 直接吃 tide-ops-capability 读 op）。
      assert.ok(
        ["builtin:observability", "builtin:fleet"].includes(board.key),
        `${board.key} has no page route — only a spec-only board may omit href`,
      );
      assert.equal(board.spec.sources.page, undefined, `${board.key} must not declare a page source after retirement`);
      continue;
    }
    const url = embedUrl(board.href);
    assert.equal(board.spec.sources.page, url, `${board.key} keeps its original route as the content source`);
    assert.ok(declaredSourceUrls(board.spec).has(url), `${board.key} route declared in sources`);
  }
});

test("platformBoardSpec keeps the original route in sources and still rejects an undeclared iframe", () => {
  const spec = platformBoardSpec({ key: "layer:rbac:rbac-console", id: "layer-rbac-x", title: "权限", description: "d", href: "#/rbac", kind: "native" });
  assert.equal(validateWorkbenchSpec(spec).ok, true);
  assert.equal(spec.sources.page, "/#/rbac");
  // 校验器仍守 iframe：有人把页面重新塞回 spec 而没在 sources 里声明，必须红。
  const tampered = {
    ...spec,
    groups: [...spec.groups, { id: "page", title: "看板页面", widgets: [{ id: "page", type: "iframe", url: "/other", static: true }] }],
  };
  const result = validateWorkbenchSpec(tampered);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.code === "SOURCE_NOT_DECLARED"));
});
