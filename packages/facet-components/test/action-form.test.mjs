// action-form provider：字段声明、gate 归属、三态与提交载荷

import test from "node:test";
import assert from "node:assert/strict";
import { providerView } from "../src/workbench/providers.mjs";

const widget = {
  id: "escalate-form",
  type: "action-form",
  ability: "legal-research",
  op: "legal.statute-validity",
  gate: "dashboard.run",
  submitLabel: "提交复核",
  fields: [
    { name: "statute", label: "法条编号", required: true, placeholder: "如 民法典第1165条" },
    { name: "strategy", label: "策略", kind: "select", options: ["快速", "严格"] },
  ],
};

test("action-form: ready 视图带 fields / action（ability + op + gate）与默认标签", () => {
  const view = providerView("action-form", { widget, data: { statute: "民法典第1165条" } });
  assert.equal(view.status, "ready");
  assert.equal(view.fields.length, 2);
  assert.deepEqual(view.fields[0], { name: "statute", label: "法条编号", kind: "text", required: true, placeholder: "如 民法典第1165条", options: undefined });
  assert.equal(view.fields[1].kind, "select");
  assert.deepEqual(view.fields[1].options, ["快速", "严格"]);
  assert.equal(view.action.ability, "legal-research");
  assert.equal(view.action.op, "legal.statute-validity");
  assert.equal(view.action.gate, "dashboard.run");
  assert.equal(view.action.label, "提交复核");
  assert.equal(view.action.confirm, false);
  assert.deepEqual(view.values, { statute: "民法典第1165条" });
});

test("action-form: 缺 action 块时回落到 widget 的 ability/op/gate，缺 gate 默认 dashboard.run", () => {
  const view = providerView("action-form", { widget: { id: "f", type: "action-form", ability: "a1", op: "o1" } });
  assert.equal(view.action.ability, "a1");
  assert.equal(view.action.op, "o1");
  assert.equal(view.action.gate, "dashboard.run");
  assert.equal(view.action.label, "提交");
  assert.deepEqual(view.fields, []);
});

test("action-form: loading / empty / error 三态，error 带 reason", () => {
  assert.equal(providerView("action-form", { widget, state: { loading: true } }).status, "loading");
  assert.equal(providerView("action-form", { widget, state: { empty: "表单不可用" } }).status, "empty");
  const error = providerView("action-form", { widget, state: { error: "权限服务不可用" } });
  assert.equal(error.status, "error");
  assert.equal(error.reason, "权限服务不可用");
  // 嵌套 action.confirm / label 透传
  const confirmed = providerView("action-form", { widget: { ...widget, submitLabel: undefined, action: { confirm: true, label: "执行" } } });
  assert.equal(confirmed.action.confirm, true);
  assert.equal(confirmed.action.label, "执行");
  // submitLabel 优先于 action.label
  assert.equal(providerView("action-form", { widget: { ...widget, action: { label: "执行" } } }).action.label, "提交复核");
});
