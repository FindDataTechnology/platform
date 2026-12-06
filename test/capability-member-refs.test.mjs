// show-per-post-capability-attribution — memberRefs attribution on the team view.
// Red-then-green: a skill shared by two member posts must carry BOTH member
// ids; a single-post skill carries only its own; per-member query is scoped;
// scope=pack carries no attribution.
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

function byName(caps) {
  return new Map(caps.map((c) => [c.name, c]));
}

test("shared skill carries both member refs", () => {
  const r = deriveCapabilities(manifest, { scope: "team" });
  const shared = byName(r.skills.resolved).get("shared-skill");
  assert.deepEqual(shared.detail.memberRefs.sort(), ["m1", "m2"]);
});

test("single-post skill carries only its own ref", () => {
  const r = deriveCapabilities(manifest, { scope: "team" });
  const only = byName(r.skills.resolved).get("only-analyst");
  assert.deepEqual(only.detail.memberRefs, ["m2"]);
});

test("per-member query is scoped to that member", () => {
  const r = deriveCapabilities(manifest, { scope: "team", memberRef: "analyst" });
  assert.deepEqual(
    r.skills.resolved.map((s) => s.name).sort(),
    ["shared-skill"],
  );
  const shared = byName(r.skills.resolved).get("shared-skill");
  assert.deepEqual(shared.detail.memberRefs, ["m1"]);
});

test("pack scope carries no attribution", () => {
  const r = deriveCapabilities(manifest, { scope: "pack" });
  for (const s of r.skills.resolved) {
    assert.equal("memberRefs" in (s.detail ?? {}), false);
  }
});