// 验收断言的字段名写错时，必须在 declare 当场拒绝。
//
// 2026-12-31 实测踩过：卡上写的是 `file-contains` + `path`（不是 `target`），
// declare 一声不吭收下，真机跑了 13 分钟（额度续跑也成功、产物也写了），结算却
// 只得到一句 `check could not be evaluated`（unknown）——因为断言要读的字段被
// 静默丢掉了。这类"静默通过、结算才 unknown"的失败最贵：花了整轮算力，答案
// 还是"不知道"。所以字段缺失/键名写错一律在声明阶段报 INVALID_CARD。
import test from "node:test";
import assert from "node:assert/strict";
import { createWorkStore } from "../packages/facet-kernel/src/work-store.js";
import { createWorkEngine } from "../packages/facet-kernel/src/work.js";

const T0 = Date.parse("2026-12-31T05:00:00.000Z");

function engine() {
  return createWorkEngine({ store: createWorkStore({ backend: "memory" }), holder: "h1", executors: [] });
}
function card(id, acceptance) {
  return {
    schema: "run-card/1",
    id,
    input: { prompt: "do the thing" },
    requires: { kinds: [], capabilities: [] },
    acceptance,
    budget: {},
    deadline: { seconds_max: 60 },
    allowed_harnesses: [],
  };
}

test("acceptance: a misspelled key (path instead of target) is rejected at declare, not left to settle as unknown", () => {
  const e = engine();
  assert.throws(
    () => e.declare(card("typo-key", [{ id: "file", kind: "file-contains", path: "out/x.md", expect: "ok" }]), { now: T0 }),
    (err) => err.code === "INVALID_CARD" && /unknown field\(s\): path/.test(err.message) && /target/.test(err.message),
  );
  assert.equal(e.get("typo-key"), null, "拒绝的卡不落台账");
});

test("acceptance: required values per kind are enforced (target / expect / rubric)", () => {
  const e = engine();
  for (const [id, acceptance, needle] of [
    ["no-target", [{ id: "a", kind: "artifact-exists" }], /needs a non-empty 'target'/],
    ["blank-target", [{ id: "a", kind: "file-contains", target: "   ", expect: "x" }], /needs a non-empty 'target'/],
    ["no-expect", [{ id: "a", kind: "output-contains" }], /needs a non-empty 'expect'/],
    ["exit-nan", [{ id: "a", kind: "exit-code", expect: "not-a-number" }], /needs a non-empty 'expect'/],
    ["no-rubric", [{ id: "a", kind: "llm-judged" }], /needs a non-empty 'rubric'/],
  ]) {
    assert.throws(() => e.declare(card(id, acceptance), { now: T0 }), (err) => err.code === "INVALID_CARD" && needle.test(err.message), id);
  }
});

test("acceptance: valid shapes still declare (command-succeeds carries no fields)", () => {
  const e = engine();
  const task = e.declare(card("shape-ok", [
    { id: "ran", kind: "command-succeeds" },
    { id: "out", kind: "output-contains", expect: "ok" },
    { id: "file", kind: "file-contains", target: "out/x.md", expect: "ok" },
    { id: "code", kind: "exit-code", expect: 0 },
    { id: "judged", kind: "llm-judged", rubric: "看起来不错" },
  ]), { now: T0 });
  assert.equal(task.acceptance.length, 5);
});
