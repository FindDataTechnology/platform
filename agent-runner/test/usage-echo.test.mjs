#!/usr/bin/env node
// ── Per-turn usage echo (wanxing resource billing) ─────────────────────────
//
//   node --test agent-runner/test/usage-echo.test.mjs
//
// The facade records what a turn cost. It can only do that if the runner
// reports the harness usage it already measures; absent usage must stay
// "unknown" (null), never be normalized into zeros (the empty-turn finding:
// a null usage proves nothing).
import assert from "node:assert/strict";
import { test } from "node:test";
import { usageOf } from "../usage.js";

test("dsh camelCase input/output shape is normalized with a total", () => {
  assert.deepEqual(usageOf({ inputTokens: 1200, outputTokens: 300 }), {
    input_tokens: 1200,
    output_tokens: 300,
    cache_read_tokens: null,
    cache_write_tokens: null,
    total_tokens: 1500,
  });
});

test("OpenAI totals + cache counters are carried through", () => {
  assert.deepEqual(
    usageOf({ prompt_tokens: 900, completion_tokens: 100, total_tokens: 1000, cache_read_input_tokens: 640, cache_creation_input_tokens: 32 }),
    { input_tokens: 900, output_tokens: 100, cache_read_tokens: 640, cache_write_tokens: 32, total_tokens: 1000 },
  );
});

test("total-only shape keeps the split null rather than inventing one", () => {
  assert.deepEqual(usageOf({ total_tokens: 700 }), {
    input_tokens: null,
    output_tokens: null,
    cache_read_tokens: null,
    cache_write_tokens: null,
    total_tokens: 700,
  });
});

test("absent usage is null, not zero", () => {
  assert.equal(usageOf(null), null);
  assert.equal(usageOf(undefined), null);
  assert.equal(usageOf({}), null);
  assert.equal(usageOf({ inputTokens: "n/a" }), null);
});

test("resourceUsage merges tokens with runner-measured CPU and memory; missing stays absent", async () => {
  const { resourceUsage } = await import("../usage.js");
  assert.deepEqual(
    resourceUsage({ usage: { inputTokens: 100, outputTokens: 20 }, cpuMs: 1234, memMbMs: 200 * 30_000 }),
    { input_tokens: 100, output_tokens: 20, cache_read_tokens: null, cache_write_tokens: null, total_tokens: 120, cpu_ms: 1234, mem_mb_ms: 6_000_000 },
  );
  assert.deepEqual(resourceUsage({ cpuMs: 50 }), { cpu_ms: 50 });
  assert.equal(resourceUsage({}), null);
});
