#!/usr/bin/env node
// ── Key bindings: per-harness / per-task resolution ─────────────────────────
// (openspec: unify-harness-capability-domain, spec harness-key-bindings)
//
//   node --test scripts/test-key-bindings.mjs

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const dir = mkdtempSync(path.join(tmpdir(), "bindings-"));
process.env.FACET_BINDINGS_PATH = path.join(dir, "key-bindings.json");
const { upsertBinding, resolveBinding, loadBindings, maskKey } = await import("../facet/cli/key-bindings.mjs");

test.after(() => rmSync(dir, { recursive: true, force: true }));

test("task binding overrides the harness binding, other tasks keep the default", () => {
  upsertBinding({ harness: "gemini-cli", key: "sk-default" });
  upsertBinding({ harness: "gemini-cli", task: "code-review", key: "sk-task" });
  assert.equal(resolveBinding({ harness: "gemini-cli", task: "code-review" }).key, "sk-task");
  assert.equal(resolveBinding({ harness: "gemini-cli", task: "other" }).key, "sk-default");
  assert.equal(resolveBinding({ harness: "gemini-cli" }).key, "sk-default");
});

test("different harnesses keep different keys", () => {
  upsertBinding({ harness: "claude-code", key: "sk-a" });
  upsertBinding({ harness: "opencode", key: "sk-b" });
  assert.equal(resolveBinding({ harness: "claude-code" }).key, "sk-a");
  assert.equal(resolveBinding({ harness: "opencode" }).key, "sk-b");
});

test("unknown harness resolves to null; unbinding removes only that entry", () => {
  assert.equal(resolveBinding({ harness: "nope" }), null);
  const before = loadBindings().length;
  upsertBinding({ harness: "opencode", key: null });
  assert.equal(resolveBinding({ harness: "opencode" }), null);
  assert.equal(loadBindings().length, before - 1);
});

test("a non-sk key is refused and keys are masked", () => {
  assert.throws(() => upsertBinding({ harness: "x", key: "wgk-abc" }), /sk-/);
  assert.match(maskKey("sk-1234567890"), /^sk-1…7890$/);
});
