// ── model follows the card's final harness (2026-12-13) ─────────────────────
//
// A claude lane tiered a small card down to doubao, and the argv kept the
// run-level model ("fable") — `--harness doubao --model fable` dies in ~1s with
// "ACP --model 参数非法". The resolution must follow taskHarness.harness.
// This pins the pure resolution contract the backlog loop relies on.
import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveHarnessModel } from "../facet/cli/harness-config.mjs";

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
