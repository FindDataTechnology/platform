// workbench-spec/1 契约（纯函数侧）

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  WORKBENCH_PROVIDER_WIDGET_TYPES,
  WORKBENCH_WIDGET_TYPES,
  declaredSourceUrls,
  normalizeWorkbenchSpec,
  validateWorkbenchSpec,
  widgetBindingState,
  workbenchAbilities,
  workbenchGroups,
  workbenchSpecDigest,
  workbenchWidgets,
} from "../src/workbench/spec.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const examplesDir = path.join(here, "../spec/examples");
const loadExample = (name) => JSON.parse(fs.readFileSync(path.join(examplesDir, `${name}.json`), "utf8"));

const spec = (over = {}) => ({
  schema: "workbench-spec/1",
  id: "t-board",
  surface: "workbench",
  title: "测试台",
  sources: { iframes: ["https://example.test/a"] },
  groups: [{ id: "g", title: "组", widgets: [{ id: "w", type: "metric", ability: "a1", op: "o1" }] }],
  ...over,
});

test("workbench spec: 三份样板均合法，digest 键序无关", () => {
  for (const name of ["serious-text-board", "investment-research-board", "knowledge-board"]) {
    const doc = loadExample(name);
    const result = validateWorkbenchSpec(doc);
    assert.equal(result.ok, true, `${name}: ${result.errors.map((e) => e.code).join(",")}`);
    // 键序颠倒后 digest 不变（stable stringify）
    const reordered = Object.fromEntries(Object.entries(doc).reverse());
    assert.match(workbenchSpecDigest(doc), /^wspec_[0-9a-f]{8}$/);
    assert.equal(workbenchSpecDigest(doc), workbenchSpecDigest(reordered));
    assert.notEqual(workbenchSpecDigest(doc), workbenchSpecDigest({ ...doc, title: `${doc.title}!` }));
  }
});

test("workbench spec: groups/widgets/abilities 投影与声明顺序一致", () => {
  const doc = loadExample("serious-text-board");
  assert.deepEqual(workbenchGroups(doc).map((g) => g.id), ["quality", "provenance", "ops"]);
  const widgets = workbenchWidgets(doc);
  assert.equal(widgets.length, 10);
  assert.equal(widgets[0].id, "case-count");
  assert.equal(widgets[0].type, "metric");
  assert.equal(widgets[0].group, "quality");
  const abilities = workbenchAbilities(doc);
  assert.ok(abilities.includes("legal-research"));
  assert.ok(abilities.includes("review-table-provenance"));
  assert.deepEqual([...abilities].sort(), abilities);
  // 扁平 widgets 等价于一个无名分组
  const flat = spec({ groups: undefined, widgets: [{ id: "w", type: "metric", ability: "a1", op: "o1" }] });
  assert.equal(workbenchGroups(flat).length, 1);
  assert.equal(workbenchGroups(flat)[0].id, "main");
});

test("workbench spec: 四个稳定错误码与未知类型的警告", () => {
  const unknownType = spec({ groups: [{ id: "g", widgets: [{ id: "w", type: "heatmap-3d", ability: "a1", op: "o1" }] }] });
  const r = validateWorkbenchSpec(unknownType);
  assert.equal(r.ok, true, "未知 widget 类型是警告不是错误（渲染 unsupported）");
  assert.deepEqual(r.warnings.map((w) => w.code), ["WIDGET_TYPE_UNKNOWN"]);
  assert.ok(WORKBENCH_PROVIDER_WIDGET_TYPES.every((t) => WORKBENCH_WIDGET_TYPES.includes(t)));
  assert.equal(WORKBENCH_WIDGET_TYPES.length, 10);

  const inline = spec({ groups: [{ id: "g", widgets: [{ id: "w", type: "metric", ability: "a1", op: "o1", script: "x" }] }] });
  assert.equal(validateWorkbenchSpec(inline).errors[0].code, "SPEC_INLINE_RENDER_FORBIDDEN");

  const badSchema = spec({ schema: "workbench-spec/2" });
  assert.ok(validateWorkbenchSpec(badSchema).errors.some((e) => e.code === "SPEC_SCHEMA_UNKNOWN"));

  const duplicate = spec({
    groups: [{ id: "g", widgets: [{ id: "w", type: "metric", ability: "a1", op: "o1" }, { id: "w", type: "metric", ability: "a1", op: "o1" }] }],
  });
  assert.ok(validateWorkbenchSpec(duplicate).errors.some((e) => e.code === "WIDGET_ID_DUPLICATE"));
});

test("workbench spec: normalizeWorkbenchSpec 抛首个错误，declaredSourceUrls 递归收集字符串", () => {
  assert.throws(
    () => normalizeWorkbenchSpec(spec({ groups: [{ id: "g", widgets: [{ id: "w", type: "metric" }] }] })),
    (error) => error.code === "WIDGET_ABILITY_REQUIRED" && /groups\[0\]\.widgets\[0\]\.ability/.test(error.message)
  );
  const urls = declaredSourceUrls({ sources: { ops: "/api/x", iframes: { a: "https://example.test/a", b: ["https://example.test/b"] } } });
  assert.deepEqual([...urls].sort(), ["/api/x", "https://example.test/a", "https://example.test/b"]);
  assert.equal(declaredSourceUrls({}).size, 0);
});

test("workbench spec: widgetBindingState 区分 static / wired / unwired", () => {
  const widget = { id: "w", type: "metric", ability: "a1", op: "o1" };
  assert.equal(widgetBindingState(widget, undefined), "wired");
  assert.equal(widgetBindingState(widget, ["a1"]), "wired");
  assert.equal(widgetBindingState(widget, ["a2"]), "unwired");
  assert.equal(widgetBindingState({ id: "n", type: "text", static: true }, ["a2"]), "static");
  assert.equal(widgetBindingState({ id: "n", type: "metric" }, ["a1"]), "unwired");
});
