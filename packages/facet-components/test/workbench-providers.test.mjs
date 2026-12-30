// 六类 provider 的 view-model 契约：每类 loading / empty / error（error 带 reason）/ ready

import test from "node:test";
import assert from "node:assert/strict";
import { PROVIDER_TYPES, hasProvider, providerView, stateGate } from "../src/workbench/providers.mjs";

const SAMPLES = {
  timeline: { widget: { id: "t", type: "timeline" }, data: [{ time: "09:00", title: "检索完成", detail: "命中 12 条", tone: "ok" }] },
  "status-grid": { widget: { id: "s", type: "status-grid" }, data: [{ name: "法条库", status: "healthy" }, { name: "判例库", status: "failed", detail: "超时" }] },
  "log-viewer": { widget: { id: "l", type: "log-viewer" }, data: [{ time: "09:00", level: "INFO", message: "started" }, "raw line"] },
  graph: { widget: { id: "g", type: "graph" }, data: { nodes: [{ id: "a", label: "民法典" }, { id: "b", label: "第1165条" }], edges: [{ from: "a", to: "b", label: "包含" }] } },
  "action-form": { widget: { id: "f", type: "action-form", ability: "a1", op: "o1", gate: "dashboard.run", fields: [{ name: "q", label: "关键词", required: true }] }, data: {} },
  iframe: { widget: { id: "i", type: "iframe", url: "https://example.test/a" }, sources: ["https://example.test/a"] },
};

for (const type of PROVIDER_TYPES) {
  test(`provider ${type}: loading / empty / error 三态 + ready`, () => {
    assert.equal(hasProvider(type), true);
    const sample = SAMPLES[type];

    const loading = providerView(type, { ...sample, state: { loading: true } });
    assert.equal(loading.type, type);
    assert.equal(loading.status, "loading");

    const error = providerView(type, { ...sample, state: { error: { reason: "上游 502", code: "UPSTREAM_DOWN" } } });
    assert.equal(error.status, "error");
    assert.equal(error.reason, "上游 502");
    assert.equal(error.code, "UPSTREAM_DOWN");

    const empty = providerView(type, { ...sample, state: { empty: { reason: "窗口内无数据" } } });
    assert.equal(empty.status, "empty");
    assert.equal(empty.reason, "窗口内无数据");

    const ready = providerView(type, sample);
    assert.equal(ready.status, "ready", `${type} 应能进入 ready：${JSON.stringify(ready)}`);
  });
}

test("provider stateGate: loading 优先于 error，error 优先于 empty，字符串也可", () => {
  assert.deepEqual(stateGate({ loading: true, error: "x", empty: "y" }), { status: "loading" });
  assert.deepEqual(stateGate({ error: "boom" }), { status: "error", reason: "boom", code: undefined });
  assert.deepEqual(stateGate({ empty: "none" }), { status: "empty", reason: "none" });
  assert.equal(stateGate(null), null);
  assert.equal(stateGate({}), null);
});

test("provider 未知类型返回 null（由 <Workbench> 渲染 unsupported）", () => {
  assert.equal(providerView("matrix", {}), null);
  assert.equal(hasProvider("matrix"), false);
  assert.equal(providerView("timeline", {}).status, "empty", "无数据即 empty，不是 ready");
});
