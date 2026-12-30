// add-dashboard-spec-migration 2.2/2.3：12 条 builtin/layer 手写看板全部经 workbench-spec/1
// 外壳接入（iframe provider，url 在 spec.sources 声明），不再有 legacy href 条目。
import test from "node:test";
import assert from "node:assert/strict";
import { BUILTIN_DASHBOARDS } from "../facet/dashboard-catalog.js";
import { buildCapabilityRegistry } from "../facet/capability-registry.js";
import { legacyWorkbenchSpec } from "../lib/legacy-dashboard-spec.js";
import { validateWorkbenchSpec, declaredSourceUrls } from "../packages/facet-components/src/workbench/spec.mjs";

const registry = buildCapabilityRegistry({ builtins: BUILTIN_DASHBOARDS });
const hostAndLayer = registry.capabilities.dashboards.filter((d) => d.source === "builtin" || d.source === "layer");

test("12 builtin/layer boards are all workbench-spec/1 backed with digest", () => {
  assert.equal(hostAndLayer.length, 12);
  for (const board of hostAndLayer) {
    assert.equal(board.renderMode, "workbench", `${board.key} renderMode`);
    assert.equal(board.legacy, false, `${board.key} legacy`);
    assert.match(board.specDigest, /^wspec_[0-9a-f]{8}$/, `${board.key} digest`);
    assert.equal(board.specErrors.length, 0, `${board.key} specErrors`);
  }
});

test("every migrated board embeds its original route via iframe declared in sources", () => {
  for (const board of hostAndLayer) {
    const iframe = board.spec.groups.flatMap((g) => g.widgets).find((w) => w.type === "iframe");
    assert.ok(iframe, `${board.key} has iframe widget`);
    assert.equal(iframe.static, true, `${board.key} iframe is static`);
    assert.ok(declaredSourceUrls(board.spec).has(iframe.url), `${board.key} iframe url declared in sources`);
    // Original href is preserved as an embedded route, not replaced by invented data.
    if (board.href.startsWith("http")) assert.equal(iframe.url, board.href);
    else if (board.href.startsWith("#/")) assert.equal(iframe.url, `/${board.href}`);
    else assert.equal(iframe.url, board.href);
  }
});

test("legacyWorkbenchSpec returns undefined when no href and rejects undeclared iframe url", () => {
  assert.equal(legacyWorkbenchSpec({ id: "x", title: "X", href: "" }), undefined);
  const spec = legacyWorkbenchSpec({ id: "layer-rbac-x", title: "权限", description: "d", href: "#/rbac", kind: "native" });
  assert.equal(validateWorkbenchSpec(spec).ok, true);
  const tampered = { ...spec, sources: { page: "/other" } };
  const result = validateWorkbenchSpec(tampered);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.code === "SOURCE_NOT_DECLARED"));
});
