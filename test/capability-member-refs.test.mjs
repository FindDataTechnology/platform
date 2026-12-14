// show-per-post-capability-attribution — memberRefs attribution on the team view.
// Red-then-green: a skill shared by two member posts must carry BOTH member
// refs; a single-post skill carries only its own; per-member query is scoped;
// scope=pack carries no attribution.
//
// 2026-12-08（sh4-console）：归属键改为 ref 优先。原因不是口味：生产
// manifest 的 fleet.members 只有 `ref`、没有 `id`，取 id 会让每条能力的
// memberRefs 退化成 [null]，共享技能也因 includes(null) 去重只剩一个。
// 下面的 manifest 两种形状都覆盖：带 id 的（老夹具）与只有 ref 的（生产真实形状）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { deriveCapabilities } from "../lib/capability-layer.js";

const manifest = {
  id: "test-pack",
  skills: [{ name: "shared-skill" }, { name: "only-analyst" }],
  fleet: {
    members: [
      { id: "m1", ref: "analyst", target: { id: "agent-a" } },
      { id: "m2", ref: "reviewer", target: { id: "agent-b" } },
    ],
  },
  agents: [
    { id: "agent-a", resources: { skills: ["shared-skill"] } },
    { id: "agent-b", resources: { skills: ["shared-skill", "only-analyst"] } },
  ],
};

// 生产形状：members 只有 ref（无 id），正是 derive 在线上拿到的输入。
const prodShaped = {
  name: "prod-shaped",
  skills: [{ name: "shared-skill" }, { name: "only-lead" }],
  fleet: {
    members: [
      { ref: "lead", title: "组长", target: { kind: "pack-preset", presetId: "agent-a" } },
      { ref: "deputy", title: "副组长", target: { kind: "pack-preset", presetId: "agent-b" } },
    ],
  },
  agents: [
    { id: "agent-a", resources: { skills: ["shared-skill", "only-lead"] } },
    { id: "agent-b", resources: { skills: ["shared-skill"] } },
  ],
};

function byName(caps) {
  return new Map(caps.map((c) => [c.name, c]));
}

test("shared skill carries both member refs", () => {
  const r = deriveCapabilities(manifest, { scope: "team" });
  const shared = byName(r.skills.resolved).get("shared-skill");
  assert.deepEqual(shared.detail.memberRefs.sort(), ["analyst", "reviewer"]);
});

test("single-post skill carries only its own ref", () => {
  const r = deriveCapabilities(manifest, { scope: "team" });
  const only = byName(r.skills.resolved).get("only-analyst");
  assert.deepEqual(only.detail.memberRefs, ["reviewer"]);
});

test("per-member query is scoped to that member", () => {
  const r = deriveCapabilities(manifest, { scope: "team", memberRef: "analyst" });
  assert.deepEqual(
    r.skills.resolved.map((s) => s.name).sort(),
    ["shared-skill"],
  );
  const shared = byName(r.skills.resolved).get("shared-skill");
  assert.deepEqual(shared.detail.memberRefs, ["analyst"]);
});

test("pack scope carries no attribution", () => {
  const r = deriveCapabilities(manifest, { scope: "pack" });
  for (const s of r.skills.resolved) {
    assert.equal("memberRefs" in (s.detail ?? {}), false);
  }
});

// ── 生产形状回归：ref-only 成员 ──────────────────────────────────────────
test("ref-only members: shared skill carries both refs, never null", () => {
  const r = deriveCapabilities(prodShaped, { scope: "team" });
  const shared = byName(r.skills.resolved).get("shared-skill");
  assert.deepEqual(shared.detail.memberRefs.sort(), ["deputy", "lead"]);
});

test("ref-only members: every attribution is a non-null ref", () => {
  const r = deriveCapabilities(prodShaped, { scope: "team" });
  for (const s of r.skills.resolved) {
    assert.ok(Array.isArray(s.detail.memberRefs) && s.detail.memberRefs.length > 0);
    for (const ref of s.detail.memberRefs) assert.equal(typeof ref, "string");
  }
});

test("ref-only members: per-member query scopes by ref", () => {
  const r = deriveCapabilities(prodShaped, { scope: "team", memberRef: "lead" });
  assert.deepEqual(r.skills.resolved.map((s) => s.name).sort(), ["only-lead", "shared-skill"]);
  assert.deepEqual(byName(r.skills.resolved).get("shared-skill").detail.memberRefs, ["lead"]);
});