// 能力层（capability-layer）：三轴模型 + 三作用域同形状 + 扩展 lineage。
// Run: node --test scripts/test-capability-layer.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import { deriveCapabilities, normalizeVisibility, projectForAudience, ORIGIN, VISIBILITY, SCOPE } from "../lib/capability-layer.js";
import { derivePillars } from "../lib/pack-pillars.js";

const M = {
  name: "t", visibility: "public",
  skills: [{ name: "a", description: "A" }, { name: "b", description: "B" }],
  mcpServers: [{ registryName: "srv1", allowTools: ["x"] }],
  agents: [
    { id: "ag1", resources: { skills: ["a"] } },
    { id: "ag2", resources: { skills: ["a", "c"], lineage: { skills: { c: { from: "a", at: "2026-11-28T00:00:00Z" } } } } },
  ],
  fleet: { members: [{ id: "m1", agentRef: "ag1" }] },
};

test("三种作用域返回同一形状（字段集合一致）", () => {
  const shapes = ["pack", "team", "agent"].map((scope) => {
    const r = deriveCapabilities(M, { scope, agentId: scope === "agent" ? "ag1" : null });
    return Object.keys(r).sort().join(",");
  });
  assert.equal(new Set(shapes).size, 1, `形状不一致: ${shapes.join(" | ")}`);
});

test("三面与 derivePillars 逐字段一致（包装而非重写）", () => {
  const r = deriveCapabilities(M, { scope: "pack" });
  const p = derivePillars(M);
  assert.deepEqual(r.pillars.memory, p.memory);
  assert.deepEqual(r.pillars.toolkit, p.toolkit);
  assert.deepEqual(r.pillars.dashboard, p.dashboard);
});

test("pack 作用域给全量 skills；agent 作用域只给它声明的", () => {
  assert.deepEqual(deriveCapabilities(M, { scope: "pack" }).skills.resolved.map((s) => s.name), ["a", "b"]);
  assert.deepEqual(deriveCapabilities(M, { scope: "agent", agentId: "ag1" }).skills.resolved.map((s) => s.name), ["a"]);
});

test("扩展声明带 lineage ⇒ origin=agent；解析不到 ⇒ unresolved 带原因", () => {
  const r = deriveCapabilities(M, { scope: "agent", agentId: "ag2" });
  const c = r.skills.resolved.find((s) => s.name === "c");
  assert.equal(c.origin, "agent", "带 lineage 的扩展应标 origin=agent");
  assert.deepEqual(c.lineage, { from: "a", at: "2026-11-28T00:00:00Z" });
  // 不带 lineage 的扩展必须进 unresolved，不能被静默丢弃
  const bad = { ...M, agents: [{ id: "x", resources: { skills: ["zzz"] } }] };
  const r2 = deriveCapabilities(bad, { scope: "agent", agentId: "x" });
  assert.deepEqual(r2.skills.resolved, []);
  assert.deepEqual(r2.skills.unresolved, [{ name: "zzz", reason: "not-declared" }]);
});

test("指名不存在的角色 ⇒ 不回落到全包", () => {
  const r = deriveCapabilities(M, { scope: "agent", agentId: "nope" });
  assert.deepEqual(r.skills.resolved, [], "不许把全包能力给一个不存在的角色");
  assert.match(r.skills.error, /not found/);
});

test("三轴取值来自闭集", () => {
  const r = deriveCapabilities(M, { scope: "pack" });
  for (const c of r.capabilities) {
    assert.ok(ORIGIN.includes(c.origin), c.origin);
    assert.ok(VISIBILITY.includes(c.visibility), c.visibility);
    assert.ok(SCOPE.includes(c.scope), c.scope);
  }
});

test("可见性归一：两套词汇合成一套，默认 private", () => {
  assert.equal(normalizeVisibility("public"), "public");
  assert.equal(normalizeVisibility("group"), "tenant");
  assert.equal(normalizeVisibility("group-restricted"), "tenant");
  assert.equal(normalizeVisibility("unlisted"), "tenant");
  assert.equal(normalizeVisibility("internal"), "private");
  assert.equal(normalizeVisibility(null), "private");
  assert.equal(normalizeVisibility("typo-value"), "private", "未知值不放宽");
});

test("presentForAudience：不可见 ⇒ opaque 占位，不是缺席", () => {
  const r = deriveCapabilities({ ...M, visibility: "private" }, { scope: "pack" });
  const forPublic = projectForAudience(r, { audience: "public" });
  assert.ok(forPublic.some((c) => c.opaque === true), "私有能力对外应呈现占位");
  assert.ok(forPublic.every((c) => c.name !== "a" || c.visibility === "public"));
  const forOwner = projectForAudience(r, { audience: "owner" });
  assert.ok(forOwner.every((c) => c.opaque !== true), "属主应看到全部");
});

test("非法 scope 被结构化拒绝", () => {
  const r = deriveCapabilities(M, { scope: "bogus" });
  assert.match(r.error, /scope must be one of/);
});

// roleSkillReport：agent-serving 的解析不再静默丢弃（capability-layer 2.3）
test("roleSkillReport 把解析不到的声明放进 unresolved 而不是丢掉", async () => {
  const { roleSkillReport } = await import("../lib/agent-serving.js");
  const manifest = { skills: [{ name: "a", description: "A" }, { name: "b", description: "B" }] };
  const agent = { id: "ag", resources: { skills: ["a", "zzz"] } };
  const r = roleSkillReport(manifest, agent);
  assert.deepEqual(r.resolved.map((s) => s.name), ["a"], "只解析到 a");
  assert.deepEqual(r.unresolved, [{ name: "zzz", reason: "not-declared" }], "zzz 必须被报告而不是丢弃");
  assert.equal(r.declared, true);
});

test("roleSkillReport：带 lineage 的扩展解析为条目（正文不在 pack 里，不假装知道）", async () => {
  const { roleSkillReport } = await import("../lib/agent-serving.js");
  const manifest = { skills: [{ name: "a", description: "A" }] };
  const agent = { id: "ag", resources: { skills: ["a", "grown"], lineage: { skills: { grown: { from: "a", at: "t0" } } } } };
  const r = roleSkillReport(manifest, agent);
  assert.deepEqual(r.resolved.map((s) => s.name), ["a", "grown"]);
  assert.equal(r.resolved[1].content, null, "正文不在 pack 里，不许编造");
  assert.equal(r.resolved[1]._extension, true);
  assert.deepEqual(r.unresolved, []);
});

test("roleSkillReport：未声明 ⇒ 全包，且 declared=false", async () => {
  const { roleSkillReport } = await import("../lib/agent-serving.js");
  const manifest = { skills: [{ name: "a" }, { name: "b" }] };
  const r = roleSkillReport(manifest, { id: "ag" });
  assert.deepEqual(r.resolved.map((s) => s.name), ["a", "b"]);
  assert.equal(r.declared, false);
});
