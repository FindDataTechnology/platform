// iframe provider：未在 spec.sources 注册的 url ⇒ SOURCE_NOT_DECLARED 且不发请求

import test from "node:test";
import assert from "node:assert/strict";
import { declaredSourceUrls, validateWorkbenchSpec } from "../src/workbench/spec.mjs";
import { providerView } from "../src/workbench/providers.mjs";

const specWith = (sources) => ({
  schema: "workbench-spec/1",
  id: "frame-board",
  title: "嵌入",
  groups: [{ id: "g", widgets: [{ id: "f", type: "iframe", static: true, url: "https://example.test/embed" }] }],
  sources,
});

test("iframe 未注册来源：provider 返回 SOURCE_NOT_DECLARED，requested=false", () => {
  const view = providerView("iframe", {
    widget: { id: "f", type: "iframe", url: "https://evil.test/x" },
    sources: declaredSourceUrls(specWith({ iframes: ["https://example.test/embed"] })),
  });
  assert.equal(view.status, "error");
  assert.equal(view.code, "SOURCE_NOT_DECLARED");
  assert.equal(view.requested, false, "未注册来源不得发请求");
  assert.equal(view.url, "https://evil.test/x");
  assert.match(view.reason, /evil\.test\/x/);
});

test("iframe 已注册来源：ready 且 requested=true；缺 url 同样拒绝", () => {
  const view = providerView("iframe", {
    widget: { id: "f", type: "iframe", url: "https://example.test/embed" },
    sources: declaredSourceUrls(specWith({ iframes: ["https://example.test/embed"] })),
  });
  assert.equal(view.status, "ready");
  assert.equal(view.requested, true);
  assert.equal(view.url, "https://example.test/embed");

  const missing = providerView("iframe", { widget: { id: "f", type: "iframe" }, sources: [] });
  assert.equal(missing.code, "SOURCE_NOT_DECLARED");
  assert.equal(missing.requested, false);
});

test("validator 与 provider 同一判据：未注册来源在 ds workbench check 层就被拒", () => {
  const bad = validateWorkbenchSpec(specWith({ iframes: ["https://example.test/other"] }));
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => e.code === "SOURCE_NOT_DECLARED"));
  assert.equal(validateWorkbenchSpec(specWith({ iframes: ["https://example.test/embed"] })).ok, true);
});
