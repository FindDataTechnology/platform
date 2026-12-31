import test from "node:test";
import assert from "node:assert/strict";
import { trialHandoff, buildTrialHandoff, type TryTarget } from "./trialHandoff.ts";

test("valid targets produce the right shape and deep link", () => {
  const cases: Array<[TryTarget, string]> = [
    [{ kind: "agent", id: "a1" }, "preset"],
    [{ kind: "preset", id: "p1" }, "preset"],
    [{ kind: "pack", id: "pk1" }, "preset"],
    [{ kind: "deployment", id: "d1" }, "preset"],
    [{ kind: "domain", id: "law" }, "domain"],
    [{ kind: "team", id: "t1" }, "cluster"],
  ];
  for (const [target, param] of cases) {
    const r = trialHandoff({ target, context: "ctx text", firstPrompt: "hello" });
    assert.equal(r.ok, true);
    if (!r.ok) continue;
    assert.deepEqual(r.target, target);
    assert.equal(r.context, "ctx text");
    assert.equal(r.firstPrompt, "hello");
    assert.equal(r.autosend, false);
    const u = new URL(r.path, "https://example.com");
    assert.equal(u.pathname, "/chat");
    assert.equal(u.searchParams.get(param), target.id);
    assert.equal(u.searchParams.get("ctx"), "ctx text");
    assert.equal(u.searchParams.get("prompt"), "hello");
    assert.equal(u.searchParams.get("autosend"), null);
  }
});

test("unknown target is rejected, never a bare /chat", () => {
  const r = trialHandoff({ target: { kind: "bogus", id: "x" } as unknown as TryTarget });
  assert.equal(r.ok, false);
  if (r.ok) return;
  assert.equal(r.reason, "unknown-target");
  assert.ok(!("path" in r));

  const missing = trialHandoff({ target: { kind: "domain", id: "  " } });
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.equal(missing.reason, "missing-id");
});

test("autosend defaults false and opts in only when true", () => {
  const off = trialHandoff({ target: { kind: "domain", id: "law" } });
  assert.equal(off.ok, true);
  if (off.ok) {
    assert.equal(off.autosend, false);
    assert.ok(!off.path.includes("autosend="));
  }

  const on = trialHandoff({ target: { kind: "domain", id: "law" }, autosend: true });
  assert.equal(on.ok, true);
  if (on.ok) {
    assert.equal(on.autosend, true);
    assert.ok(new URL(on.path, "https://example.com").searchParams.get("autosend") === "1");
  }
});

test("legacy positional builder keeps working", () => {
  const handoff = buildTrialHandoff({ kind: "pack", id: "pk1" }, "from market");
  assert.deepEqual(handoff, { ok: true, path: "/chat?preset=pk1&ctx=from+market" });
  const rejected = buildTrialHandoff({ kind: "ghost", id: "x" } as unknown as TryTarget);
  assert.deepEqual(rejected, { ok: false, reason: "unknown-target" });
});
