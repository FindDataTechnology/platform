// ── task-key-bindings —— execution-plane resolution invariants ──────────────
// (openspec: unify-harness-capability-domain, spec harness-key-bindings)
//
// Run: node --test lib/task-key-bindings.test.js

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const { resolveTaskKeyBinding, loadTaskBindings, publicTaskBinding, maskBindingKey, TASK_BINDING_ERRORS } = await import("./task-key-bindings.js");

test("a task override wins over its harness default; other tasks keep the default", () => {
  const bindings = [
    { harness: "claude-code", task: null, key: "sk-harness", model: "m-default" },
    { harness: "claude-code", task: "job-1", key: "sk-task", model: "m-task" },
  ];
  const hit = resolveTaskKeyBinding({ bindings, harness: "claude-code", task: "job-1" });
  assert.equal(hit.ok, true);
  assert.equal(hit.source, "task");
  assert.equal(hit.binding.key, "sk-task");
  assert.equal(hit.binding.model, "m-task");

  const other = resolveTaskKeyBinding({ bindings, harness: "claude-code", task: "job-2" });
  assert.equal(other.source, "harness");
  assert.equal(other.binding.key, "sk-harness");
});

test("different harnesses resolve their own bindings", () => {
  const bindings = [
    { harness: "claude-code", key: "sk-a" },
    { harness: "gemini-cli", key: "sk-b" },
  ];
  assert.equal(resolveTaskKeyBinding({ bindings, harness: "claude-code" }).binding.key, "sk-a");
  assert.equal(resolveTaskKeyBinding({ bindings, harness: "gemini-cli" }).binding.key, "sk-b");
});

test("a missing binding degrades task → harness → deployment default → none", () => {
  const bindings = [{ harness: "claude-code", task: null, model: "m-harness" }];
  // task layer missing, harness layer present
  assert.equal(resolveTaskKeyBinding({ bindings, harness: "claude-code", task: "job-x" }).source, "harness");
  // no harness entry → deployment default
  const viaDefault = resolveTaskKeyBinding({ bindings: [], harness: "opencode", task: "job-x", fallback: { key: "sk-default" } });
  assert.equal(viaDefault.source, "default");
  assert.equal(viaDefault.binding.key, "sk-default");
  // nothing declared anywhere → none (the caller must remain byte-identical)
  const none = resolveTaskKeyBinding({ bindings: [], harness: "opencode", task: "job-x" });
  assert.deepEqual(none, { ok: true, binding: null, source: "none" });
});

test("an explicitly required but absent binding fails structurally, naming harness and task", () => {
  const r = resolveTaskKeyBinding({ bindings: [], harness: "gemini-cli", task: "job-9", required: true });
  assert.equal(r.ok, false);
  assert.equal(r.error.code, TASK_BINDING_ERRORS.UNRESOLVED);
  assert.equal(r.error.harness, "gemini-cli");
  assert.equal(r.error.task, "job-9");
  assert.match(r.error.message, /gemini-cli/);
  assert.match(r.error.message, /job-9/);
});

test("a declared keyRef that cannot resolve fails — no substitution", () => {
  const bindings = [
    { harness: "claude-code", task: null, key: "sk-fallback" },
    { harness: "claude-code", task: "job-1", keyRef: "secret://missing" },
  ];
  const r = resolveTaskKeyBinding({ bindings, harness: "claude-code", task: "job-1", resolveRef: () => null });
  assert.equal(r.ok, false);
  assert.equal(r.error.code, TASK_BINDING_ERRORS.KEY_REF);
  assert.equal(r.error.source, "task");
});

test("keyRef resolves through the injected store without exposing the reference value as a key", () => {
  const bindings = [{ harness: "claude-code", keyRef: "secret://prod" }];
  const r = resolveTaskKeyBinding({ bindings, harness: "claude-code", resolveRef: () => "sk-resolved" });
  assert.equal(r.ok, true);
  assert.equal(r.binding.key, "sk-resolved");
  assert.equal(r.binding.keyRef, "secret://prod");
});

test("an empty declared binding is a configuration error, not a fall-through", () => {
  const bindings = [{ harness: "claude-code", task: null, model: "m" }, { harness: "claude-code", task: "job-1" }];
  const r = resolveTaskKeyBinding({ bindings, harness: "claude-code", task: "job-1" });
  assert.equal(r.ok, false);
  assert.equal(r.error.code, TASK_BINDING_ERRORS.INCOMPLETE);
});

test("the public projection and errors never carry raw key material", () => {
  const key = "sk-verysecretvalue1234";
  const hit = resolveTaskKeyBinding({ bindings: [{ harness: "x", key }], harness: "x" });
  const pub = publicTaskBinding(hit.binding);
  assert.equal(pub.maskedKey, "sk-v…1234");
  assert.ok(!JSON.stringify(pub).includes(key), "projection leaks the key");
  assert.equal(maskBindingKey("sk-short"), "sk-…");

  const err = resolveTaskKeyBinding({ bindings: [{ harness: "x", keyRef: "secret://k" }], harness: "x", resolveRef: () => null });
  assert.ok(!JSON.stringify(err).includes("sk-"), "error leaks key material");
  assert.ok(JSON.stringify(err).includes("secret://k"), "a reference is named, never a secret value");
});

test("loadTaskBindings reads the facet store and degrades to [] on any failure", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "taskbind-"));
  try {
    const file = path.join(dir, "key-bindings.json");
    writeFileSync(file, JSON.stringify({ schema: "facet-key-bindings/v1", bindings: [{ harness: "x", key: "sk-a" }] }));
    assert.equal(loadTaskBindings({ file }).length, 1);
    assert.deepEqual(loadTaskBindings({ file: path.join(dir, "absent.json") }), []);
    writeFileSync(file, "{not json");
    assert.deepEqual(loadTaskBindings({ file }), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the turn seam fails structurally before any runtime work when a declared binding is unresolvable", async () => {
  const { runPersonaTurn } = await import("../server/cron-runner.js");
  const out = await runPersonaTurn(
    { taskKeyBindings: [] },
    // Declare a HOSTED harness: this test pins the binding gate, and the
    // unhosted-harness gate (honor-declared-execution-harness) runs first and
    // would answer for gemini-cli instead.
    { id: "job-x", harness: "dsh", keyBindingRequired: true, prompt: "p" },
    1000,
    new Map(),
  );
  assert.equal(out.ok, false);
  assert.match(out.error, /task_binding_unresolved/);
  assert.match(out.error, /dsh/);
  assert.match(out.error, /job-x/);
  assert.equal(out.detail.taskBinding.code, TASK_BINDING_ERRORS.UNRESOLVED);
});
