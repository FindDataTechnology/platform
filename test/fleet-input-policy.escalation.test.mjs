// 升级类别 × 波次级处置（add-tide-coding-domain 4.3）。
//
// 负向对照：岗位上只声明一类时，舰队声明的其他类必须仍在——若整字段覆盖，
// 「停下等人」会静默变成默认值，而那正是最需要人裁决的场合。
//
// Run: node --test test/fleet-input-policy.escalation.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";

const { parseInputPolicy, resolveInputPolicy, ESCALATION_CATEGORY_VOCAB } = await import(
  "../server/fleet-input-policy.js"
);

test("五类升级类别全接受，未知类别与未知模式丢弃而非修复", () => {
  const all = Object.fromEntries(ESCALATION_CATEGORY_VOCAB.map((c) => [c, "silent"]));
  assert.deepEqual(parseInputPolicy({ escalationPolicy: all }).escalationPolicy, all);

  const dirty = parseInputPolicy({
    escalationPolicy: { "made-up": "silent", "ci-red": "nonsense", "acceptance-fail": "record-and-continue" },
  });
  assert.deepEqual(dirty.escalationPolicy, { "acceptance-fail": "record-and-continue" });
});

test("三档处置模式都能解析", () => {
  for (const mode of ["block-until-human", "record-and-continue", "silent"]) {
    const p = parseInputPolicy({ escalationPolicy: { "ci-red": mode } });
    assert.equal(p.escalationPolicy["ci-red"], mode);
  }
});

test("逐类别合并：岗位只声明一类不得清掉舰队的其他类（负向对照）", () => {
  const merged = resolveInputPolicy({
    fleet: { escalationPolicy: { "ci-red": "silent", "spec-ambiguity": "block-until-human" } },
    member: { escalationPolicy: { "ci-red": "block-until-human" } },
  });
  assert.equal(merged.escalationPolicy["ci-red"], "block-until-human", "岗位优先");
  assert.equal(
    merged.escalationPolicy["spec-ambiguity"],
    "block-until-human",
    "岗位没声明的类必须继承舰队——丢了它，最需要人裁决的升级会静默走默认",
  );
});

test("无升级策略时行为与引入本能力前一致", () => {
  assert.equal(parseInputPolicy({}), null);
  assert.equal(resolveInputPolicy({ member: null, fleet: null }), null);
  const plain = resolveInputPolicy({ fleet: { perTurnQuota: 2 } });
  assert.deepEqual(plain, { perTurnQuota: 2 });
  assert.equal(plain.escalationPolicy, undefined);
});
