// Model attribution fallback (record-model-on-turn-records 3.2): when the
// adapter reports an empty model (ACP setModel unavailable → model:null,
// fromDeclaration:false), the recorded turn attributes the runner-resolved
// model instead of writing `null`. Pure table tests, no child spawn.
//
//   node --test test/manager-model-fallback.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { attributedModel } from "../agent-runner/manager.js";

test("non-empty adapter-reported object model wins", () => {
  const out = { model: { model: "claude-sonnet-4-5", fromDeclaration: true } };
  assert.equal(attributedModel(out, "deepseek-v4.1-flash"), "claude-sonnet-4-5");
});

test("adapter-reported string model wins", () => {
  assert.equal(attributedModel({ model: "glm-5.3-flash" }, "deepseek-v4.1-flash"), "glm-5.3-flash");
});

test("adapter model:null falls back to the resolved entry model", () => {
  const out = { model: { model: null, fromDeclaration: false, reason: "session/set_config_option Method not found" } };
  assert.equal(attributedModel(out, "deepseek-v4.1-flash"), "deepseek-v4.1-flash");
});

test("adapter empty-string model falls back to the resolved entry model", () => {
  const out = { model: { model: "", fromDeclaration: false } };
  assert.equal(attributedModel(out, "deepseek-v4.1-flash"), "deepseek-v4.1-flash");
});

test("absent out.model falls back to the resolved entry model", () => {
  assert.equal(attributedModel({}, "deepseek-v4.1-flash"), "deepseek-v4.1-flash");
});

test("resolved empty value passes through unchanged (no fabricated model)", () => {
  assert.equal(attributedModel({ model: { model: null, fromDeclaration: false } }, ""), "");
});
