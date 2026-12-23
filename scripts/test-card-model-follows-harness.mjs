// ── model follows the card's final harness (2026-12-13) ─────────────────────
//
// A claude lane tiered a small card down to doubao, and the argv kept the
// run-level model ("fable") — `--harness doubao --model fable` dies in ~1s with
// "ACP --model 参数非法". The resolution must follow taskHarness.harness.
// This pins the pure resolution contract the backlog loop relies on.
import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveHarnessModel } from "../facet/cli/harness-config.mjs";
import { harnessKnowsModel, smartModelOf } from "./lib/harness-models.mjs";

const config = { models: { claude: "fable", doubao: "DeepSeek V4.1 Flash" } };

test("card downgraded to doubao gets doubao's model, not the lane's", () => {
  const m = resolveHarnessModel({ name: "doubao", explicit: null, config });
  assert.equal(m.model, "DeepSeek V4.1 Flash");
  assert.match(m.origin, /doubao/);
});

test("explicit --model still wins over any config", () => {
  const m = resolveHarnessModel({ name: "doubao", explicit: "some-explicit-model", config });
  assert.equal(m.model, "some-explicit-model");
  assert.equal(m.origin, "explicit");
});

test("unknown harness + no explicit = harness-default (caller falls back)", () => {
  const m = resolveHarnessModel({ name: "mystery", explicit: null, config });
  assert.equal(m.model, null);
});

test("fallback pool harnesses resolve their own models, not the lane's doubao model", () => {
  const threeLane = {
    models: {
      "doubao-cdp": "DeepSeek V4.1 Flash",
      "doubao-acp": "DeepSeek V4.1 Flash",
      "codex-acp": "deepseek-flash",
      "claude-acp": "fable",
    },
  };
  assert.equal(resolveHarnessModel({ name: "claude-acp", explicit: null, config: threeLane }).model, "fable");
  assert.equal(resolveHarnessModel({ name: "codex-acp", explicit: null, config: threeLane }).model, "deepseek-flash");
  assert.equal(harnessKnowsModel("claude-acp", "DeepSeek V4.1 Flash"), false, "豆包模型不合法于 claude-acp");
  assert.equal(smartModelOf("claude-acp"), "fable");
  assert.ok(smartModelOf("codex-acp"));
  assert.equal(smartModelOf("codex-acp"), "deepseek-v4.1-flash");
  assert.ok(harnessKnowsModel("codex-acp", "deepseek-v4.1-flash"));
  // 若旧 lane 把其 doubao 模型当 explicit 传给 fallback harness，runner 必须丢弃并改用该 harness 自己的模型
  assert.equal(resolveHarnessModel({ name: "claude-acp", explicit: "DeepSeek V4.1 Flash", config: threeLane }).model, "DeepSeek V4.1 Flash");
  assert.equal(
    harnessKnowsModel("claude-acp", resolveHarnessModel({ name: "claude-acp", explicit: "DeepSeek V4.1 Flash", config: threeLane }).model),
    false,
    "显式模型跨 harness 不兼容时由 runner 的 crossHarness 分支改走 config/smart model",
  );
});
