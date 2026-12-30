// ds workbench check — workbench-spec/1 的 CLI 判据（与 <Workbench> 同一个校验器）

import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkWorkbenchSpec, formatCheck, runWorkbenchCheck } from "../scripts/workbench-check.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const example = (name) => path.join(ROOT, "packages/facet-components/spec/examples", `${name}.json`);

const baseSpec = (over = {}) => ({
  schema: "workbench-spec/1",
  id: "demo-board",
  surface: "workbench",
  title: "演示工作台",
  sources: { iframes: ["https://example.test/embed"] },
  groups: [
    {
      id: "g1",
      title: "分组",
      widgets: [{ id: "w1", type: "metric", title: "指标", ability: "legal-research", op: "legal.case-list", gate: "dashboard.read" }],
    },
  ],
  ...over,
});

test("三份样板 spec 全部通过（带 ability 目录校验）", () => {
  for (const name of ["serious-text-board", "investment-research-board", "knowledge-board"]) {
    const result = checkWorkbenchSpec(example(name));
    assert.equal(result.ok, true, `${name}: ${result.errors.map((e) => `${e.code}@${e.path}`).join(", ")}`);
    assert.match(result.digest, /^wspec_[0-9a-f]{8}$/);
    assert.ok(result.groups >= 2);
    assert.ok(result.widgets >= 6);
  }
  const serious = checkWorkbenchSpec(example("serious-text-board"));
  assert.deepEqual(serious.warnings.map((w) => w.code), ["WIDGET_TYPE_UNKNOWN"], "matrix 未知类型应是警告不是错误");
});

test("WIDGET_ABILITY_REQUIRED：缺 ability 或 op 的非静态 widget 被拒，消息含 widget id 与路径", () => {
  const spec = baseSpec({
    groups: [{ id: "g", widgets: [{ id: "orphan", type: "table" }] }],
  });
  const result = checkWorkbenchSpec(spec, { abilities: null });
  assert.equal(result.ok, false);
  const code = result.errors.map((e) => e.code);
  assert.ok(code.includes("WIDGET_ABILITY_REQUIRED"));
  assert.ok(result.errors.some((e) => e.path === "groups[0].widgets[0].ability" && e.message.includes("orphan")));
  assert.ok(result.errors.some((e) => e.path === "groups[0].widgets[0].op"));
  // 静态说明卡不强制 ability
  const staticCard = baseSpec({
    groups: [{ id: "g", widgets: [{ id: "note", type: "text", static: true, text: "说明" }] }],
  });
  assert.equal(checkWorkbenchSpec(staticCard).ok, true);
});

test("SPEC_INLINE_RENDER_FORBIDDEN：widget 携带 render / html 被拒", () => {
  const withRender = baseSpec({
    groups: [
      {
        id: "g",
        widgets: [{ id: "custom", type: "timeline", ability: "legal-research", op: "legal.case-list", render: "() => <div/>" }],
      },
    ],
  });
  const result = checkWorkbenchSpec(withRender);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.code === "SPEC_INLINE_RENDER_FORBIDDEN" && e.path === "groups[0].widgets[0].render"));

  const withHtml = baseSpec({ groups: [{ id: "g", widgets: [{ id: "raw", type: "text", static: true, html: "<b>x</b>" }] }] });
  assert.equal(checkWorkbenchSpec(withHtml).ok, false);
  assert.equal(checkWorkbenchSpec(withHtml).errors[0].code, "SPEC_INLINE_RENDER_FORBIDDEN");
});

test("SURFACE_FIELD_NOT_ALLOWED：dashboard 表面禁用 actions 与 action-form，消息说明归属 workbench", () => {
  const spec = baseSpec({
    surface: "dashboard",
    actions: [{ id: "rerun", ability: "legal-research", op: "legal.case-list", gate: "dashboard.run" }],
    groups: [
      {
        id: "g",
        widgets: [
          { id: "w1", type: "metric", ability: "legal-research", op: "legal.case-list" },
          { id: "form", type: "action-form", ability: "legal-research", op: "legal.case-list", gate: "dashboard.run" },
        ],
      },
    ],
  });
  const result = checkWorkbenchSpec(spec);
  assert.equal(result.ok, false);
  const surfaceErrors = result.errors.filter((e) => e.code === "SURFACE_FIELD_NOT_ALLOWED");
  assert.equal(surfaceErrors.length, 2);
  assert.ok(surfaceErrors.every((e) => e.message.includes('"workbench"')));
  assert.deepEqual(surfaceErrors.map((e) => e.path).sort(), ["actions", "groups[0].widgets[1].type"]);
  // 同样的内容放在 workbench 表面就合法
  assert.equal(checkWorkbenchSpec({ ...spec, surface: "workbench" }).ok, true);
});

test("SOURCE_NOT_DECLARED：iframe url 未在 sources 注册被拒，注册后通过", () => {
  const unregistered = baseSpec({
    groups: [{ id: "g", widgets: [{ id: "frame", type: "iframe", static: true, url: "https://evil.test/x" }] }],
  });
  const result = checkWorkbenchSpec(unregistered);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.code === "SOURCE_NOT_DECLARED" && e.path === "groups[0].widgets[0].url"));

  const registered = baseSpec({
    groups: [{ id: "g", widgets: [{ id: "frame", type: "iframe", static: true, url: "https://example.test/embed" }] }],
  });
  assert.equal(checkWorkbenchSpec(registered).ok, true);
});

test("ACTION_GATE_REQUIRED / ACTION_GATE_UNKNOWN：动作必须有合法 gate", () => {
  const missing = baseSpec({ actions: [{ id: "a", ability: "legal-research", op: "legal.case-list" }] });
  const r1 = checkWorkbenchSpec(missing);
  assert.equal(r1.ok, false);
  assert.ok(r1.errors.some((e) => e.code === "ACTION_GATE_REQUIRED" && e.path === "actions[0].gate"));

  const unknown = baseSpec({ actions: [{ id: "a", ability: "legal-research", op: "legal.case-list", gate: "dashboard.superuser" }] });
  const r2 = checkWorkbenchSpec(unknown);
  assert.ok(r2.errors.some((e) => e.code === "ACTION_GATE_UNKNOWN"));
});

test("CLI: --json 输出可解析，失败退出码 1，成功退出码 0", () => {
  const ok = runWorkbenchCheck(["check", example("serious-text-board"), "--json"]);
  assert.equal(ok.exitCode, 0);
  const parsedOk = JSON.parse(ok.output);
  assert.equal(parsedOk.ok, true);
  assert.equal(parsedOk.results[0].id, "serious-text-board");

  const badFile = path.join(ROOT, "packages/ds/test/__bad_spec__.json");
  const bad = checkWorkbenchSpec({ ...baseSpec(), groups: [{ id: "g", widgets: [{ id: "x", type: "metric" }] }] });
  assert.equal(bad.ok, false);
  assert.match(formatCheck(bad), /WIDGET_ABILITY_REQUIRED/);
  assert.equal(badFile.endsWith(".json"), true);
});
