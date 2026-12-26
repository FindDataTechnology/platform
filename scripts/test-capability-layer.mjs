// 能力层（capability-layer）：三轴模型 + 三作用域同形状 + 扩展 lineage。
// Run: node --test scripts/test-capability-layer.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import { deriveCapabilities, normalizeVisibility, projectForAudience, ORIGIN, VISIBILITY, SCOPE, MUTABILITY, defaultMutabilityFor, evaluateCapabilityWrite } from "../lib/capability-layer.js";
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
    assert.ok(MUTABILITY.includes(c.mutability), c.mutability);
  }
});

test("第四轴：三作用域的每条能力都带 mutability 且形状一致", () => {
  for (const scope of ["pack", "team", "agent"]) {
    const r = deriveCapabilities(M, { scope, agentId: scope === "agent" ? "ag1" : null });
    for (const c of r.capabilities) {
      assert.ok(Object.hasOwn(c, "mutability"), `${scope}: ${c.name} 缺 mutability`);
      assert.equal(c.mutability, "locked", "缺省必须锁住");
    }
  }
  // 显式声明可越过 origin：pack 的 skill 声明 editable ⇒ 条目如实携带
  const m = { ...M, skills: [{ name: "a", mutability: "editable" }] };
  const c = deriveCapabilities(m, { scope: "pack" }).capabilities.find((x) => x.name === "a");
  assert.equal(c.mutability, "editable");
  assert.equal(defaultMutabilityFor("pack"), "locked");
  assert.equal(defaultMutabilityFor("agent"), null, "非 pack 未声明时由 mode 决定，不偷发 editable");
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

// 可见性投影三档（capability-layer 3.2/3.3）：不可见 ⇒ opaque 占位，不是缺席。
test("三档受众：public 只见 public，tenant 加见 tenant，owner 全见", () => {
  const r = deriveCapabilities({ name: "t", visibility: "public", skills: [{ name: "pub", description: "P" }], agents: [] }, { scope: "pack" });
  r.capabilities.push({ kind: "skill", name: "hidden", origin: "agent", visibility: "private", scope: "local", lineage: null, detail: null });
  r.capabilities.push({ kind: "mcp", name: "shared-srv", origin: "pack", visibility: "tenant", scope: "shared", lineage: null, detail: null });

  const names = (a) => projectForAudience(r, { audience: a }).map((c) => (c.opaque ? "[opaque]" : c.name));
  assert.deepEqual(names("public"), ["pub", "[opaque]", "[opaque]"]);
  assert.deepEqual(names("tenant"), ["pub", "[opaque]", "shared-srv"]);
  assert.deepEqual(names("owner"), ["pub", "hidden", "shared-srv"]);
});

test("opaque 占位带说明，且不泄露名字", () => {
  const r = deriveCapabilities({ name: "t", visibility: "private", skills: [{ name: "secret", description: "S" }], agents: [] }, { scope: "pack" });
  const [c] = projectForAudience(r, { audience: "public" });
  assert.equal(c.opaque, true);
  assert.equal(c.name, null, "占位不得带出原名字");
  assert.equal(c.note, "由提供方维护");
});

test("缺省 visibility 是 private（租来的 agent 默认不公开内部）", () => {
  // manifest 未声明 visibility 时，pack 的条目应落到 private
  const r = deriveCapabilities({ name: "t", skills: [{ name: "x", description: "X" }], agents: [] }, { scope: "pack" });
  assert.equal(r.capabilities[0].visibility, "private");
  const projected = projectForAudience(r, { audience: "public" });
  assert.equal(projected[0].opaque, true, "缺省 private ⇒ 对外是占位");
});

// 演化策略三档（capability-layer 4.x）：策略是声明，不写死。
test("manual 模式下 agent 写入停在待批", async () => {
  const { evaluateCapabilityWrite } = await import("../lib/capability-layer.js");
  const r = evaluateCapabilityWrite({ mode: "manual", write: { origin: "agent", scope: "local", name: "x" }, actor: "agent" });
  assert.equal(r.accepted, false);
  assert.equal(r.needsApproval, true);
});

test("agent-decides 接受 agent 对 local 的写入", async () => {
  const { evaluateCapabilityWrite } = await import("../lib/capability-layer.js");
  const r = evaluateCapabilityWrite({ mode: "agent-decides", write: { origin: "agent", scope: "local", name: "x" }, actor: "agent" });
  assert.equal(r.accepted, true);
});

test("任何模式都不得覆盖 pack 声明的条目", async () => {
  const { evaluateCapabilityWrite } = await import("../lib/capability-layer.js");
  for (const mode of ["manual", "auto-low-risk", "agent-decides"]) {
    const r = evaluateCapabilityWrite({ mode, write: { origin: "pack", scope: "local", name: "x" }, actor: "agent" });
    assert.equal(r.accepted, false, `${mode} 不该允许覆盖 pack 条目`);
  }
});

test("agent-decides 不覆盖 shared/pinned（团队一致面）", async () => {
  const { evaluateCapabilityWrite } = await import("../lib/capability-layer.js");
  const r = evaluateCapabilityWrite({ mode: "agent-decides", write: { origin: "agent", scope: "shared", name: "x" }, actor: "agent" });
  assert.equal(r.accepted, false);
  assert.match(r.reason, /scope=local/);
});

test("auto-low-risk：低风险通过，高风险待人批", async () => {
  const { evaluateCapabilityWrite } = await import("../lib/capability-layer.js");
  const low = evaluateCapabilityWrite({ mode: "auto-low-risk", write: { origin: "agent", scope: "local" }, actor: "agent", risk: "low" });
  const high = evaluateCapabilityWrite({ mode: "auto-low-risk", write: { origin: "agent", scope: "local" }, actor: "agent", risk: "high" });
  assert.equal(low.accepted, true);
  assert.equal(high.accepted, false);
  assert.equal(high.needsApproval, true);
});

test("未知演化模式回落到 manual，不放宽", async () => {
  const { normalizeEvolutionMode, evaluateCapabilityWrite } = await import("../lib/capability-layer.js");
  assert.equal(normalizeEvolutionMode("bogus"), "manual");
  const r = evaluateCapabilityWrite({ mode: "bogus", write: { origin: "agent", scope: "local" }, actor: "agent" });
  assert.equal(r.accepted, false, "拼错的模式不该意外放宽");
});

// 消费面接入（capability-layer 5.x）：新增 capabilities 字段不得改变 pillars 的形状。
test("生产样本：capabilities.pillars 与 derivePillars 逐字段一致", async () => {
  // 用一个真实形状的 manifest（含 skills / mcpServers / memory / console / fleet）
  const m = {
    name: "样例包", version: "1.0.0", description: "d", category: "fleet", visibility: "public",
    skills: [{ name: "s1", description: "S1", content: "x".repeat(300) }],
    mcpServers: [{ registryName: "srv", allowTools: ["t1"] }],
    memory: { store: { home: "fleet" } },
    agents: [{ id: "a1", name: "岗1", persona: "p", resources: { skills: ["s1"] } }],
    fleet: { members: [{ id: "m1", agentRef: "a1" }] },
  };
  const c = deriveCapabilities(m, { scope: "pack" });
  const p = derivePillars(m);
  assert.deepEqual(c.pillars, p, "包装必须无损");
  assert.ok(Array.isArray(c.capabilities), "capabilities 是数组");
  assert.ok(c.capabilities.length > 0, "样例包应有能力条目");
});

// 读面接入（capability-layer 5.x）：内联 skill 不参与可见性过滤。
test("pack 内联的 skill 不因 registry 可见性而被藏掉", () => {
  // 场景：某个 skill 在 registry 里是 private，但它是被这个 pack 内联分发的。
  // 买家装上就有了——按 registry 可见性藏它会让已付费的包突然少能力。
  const manifest = { name: "t", visibility: "private", skills: [{ name: "inlined", description: "I" }], agents: [] };
  const r = deriveCapabilities(manifest, { scope: "pack" });
  const inline = new Set((manifest.skills ?? []).map((s) => s.name));
  // 模拟详情端点的组合逻辑
  const combined = r.capabilities
    .filter((c) => c.kind === "skill" && inline.has(c.name))
    .concat(projectForAudience(r, { audience: "public" }).filter((c) => !(c.kind === "skill" && inline.has(c.name))));
  const inlined = combined.find((c) => c.name === "inlined");
  assert.ok(inlined, "内联 skill 必须在结果里");
  assert.notEqual(inlined.opaque, true, "内联 skill 不得被投影成占位");
});

// 5.3：团队结构把能力面当作投影（不持有字段、依赖单向）。
test("团队结构的能力投影：返回 scope=team 的推导，且不新增真源字段", async () => {
  const { projectCapabilitiesForTeam } = await import("../lib/team-structure.js");
  const doc = {
    name: "样例团队", version: "1.0.0", description: "d", category: "fleet",
    skills: [{ name: "s1", description: "S1", content: "x".repeat(300) }],
    mcpServers: [{ registryName: "srv", allowTools: ["t1"] }],
    agents: [{ id: "a1", name: "岗1", persona: "p", resources: { skills: ["s1"] } }],
    fleet: { name: "样例团队", members: [{ ref: "m1", title: "岗1", target: { kind: "pack-preset", packId: "{{PACK_ID}}", presetId: "a1" } }] },
  };
  const r = projectCapabilitiesForTeam(doc);
  assert.equal(r.ok, true, JSON.stringify(r.reason));
  assert.equal(r.scope, "team");
  assert.ok(Array.isArray(r.capabilities));
});

test("团队声明不合法 ⇒ 能力面如实不可得，不回落到全包", async () => {
  const { projectCapabilitiesForTeam } = await import("../lib/team-structure.js");
  const r = projectCapabilitiesForTeam({ name: "x", fleet: { members: "not-an-array" } });
  assert.equal(r.ok, false);
  assert.ok(r.reason, "必须给出原因");
  assert.equal(r.capabilities, undefined, "不许回落到一份看起来正常的能力表");
});

test("依赖单向：capability-layer 不 import team-structure（无环）", async () => {
  const fs = await import("node:fs/promises");
  const src = await fs.readFile(new URL("../lib/capability-layer.js", import.meta.url), "utf8");
  assert.ok(!/from "\.\/team-structure\.js"/.test(src), "capability-layer 不得反向依赖 team-structure");
});

// team scope 的成员解析（2026-11-28 生产实撞）。
// 真实 manifest 的成员用 `target: {kind, id}`，不是裸 agentRef/preset/agentId。
// 早先按后者取永远匹配不到，team scope 的 skills 恒为空——静默返回空数组
// 比报错更难发现，所以这条测试用生产里的真实形状。
test("team scope 解析 target.id（existing-persona 形状）", () => {
  const m = {
    name: "t", skills: [{ name: "s1", description: "S1" }, { name: "s2", description: "S2" }],
    agents: [
      { id: "a1", name: "岗1", resources: { skills: ["s1"] } },
      { id: "a2", name: "岗2", resources: { skills: ["s2"] } },
    ],
    fleet: { members: [
      { ref: "m1", title: "岗1", target: { kind: "existing-persona", id: "a1" } },
      { ref: "m2", title: "岗2", target: { kind: "existing-persona", id: "a2" } },
    ] },
  };
  const r = deriveCapabilities(m, { scope: "team" });
  assert.deepEqual(r.skills.resolved.map((s) => s.name).sort(), ["s1", "s2"], "两个成员的技能都该出现");
});

test("team scope 解析 target.presetId（pack-preset 形状）", () => {
  const m = {
    name: "t", skills: [{ name: "s1", description: "S1" }],
    agents: [{ id: "a1", name: "岗1", resources: { skills: ["s1"] } }],
    fleet: { members: [{ ref: "m1", title: "岗1", target: { kind: "pack-preset", packId: "{{PACK_ID}}", presetId: "a1" } }] },
  };
  const r = deriveCapabilities(m, { scope: "team" });
  assert.deepEqual(r.skills.resolved.map((s) => s.name), ["s1"]);
});

test("team scope 支持 memberRef 只取一个成员", () => {
  const m = {
    name: "t", skills: [{ name: "s1" }, { name: "s2" }],
    agents: [
      { id: "a1", resources: { skills: ["s1"] } },
      { id: "a2", resources: { skills: ["s2"] } },
    ],
    fleet: { members: [
      { ref: "m1", target: { kind: "existing-persona", id: "a1" } },
      { ref: "m2", target: { kind: "existing-persona", id: "a2" } },
    ] },
  };
  const r = deriveCapabilities(m, { scope: "team", memberRef: "m2" });
  assert.deepEqual(r.skills.resolved.map((s) => s.name), ["s2"]);
});

// ── flexible-surface-composition 1.2：第四轴逐条判定，与 origin 正交 ────────
test("mutability=locked 一律拒，提示 fork", () => {
  for (const origin of ["pack", "agent", "evolved"]) {
    const r = evaluateCapabilityWrite({ mode: "agent-decides", write: { origin, scope: "local", mutability: "locked" }, actor: "agent" });
    assert.equal(r.accepted, false, `${origin}/locked 不该接受`);
    assert.match(r.reason, /fork/);
  }
});

test("mutability=forkable 接受为副本，带 fork 标记且原件不动", () => {
  const r = evaluateCapabilityWrite({ mode: "manual", write: { origin: "pack", scope: "pinned", mutability: "forkable" }, actor: "agent" });
  assert.equal(r.accepted, true);
  assert.equal(r.fork, true);
  assert.match(r.reason, /local fork/);
});

test("mutability=editable 越过 pack 来源一刀切，仍守 mode 的 scope 边界", () => {
  const accepted = evaluateCapabilityWrite({ mode: "agent-decides", write: { origin: "pack", scope: "local", mutability: "editable" }, actor: "agent" });
  assert.equal(accepted.accepted, true, "editable 不该因来源是 pack 被拒");
  const rejected = evaluateCapabilityWrite({ mode: "agent-decides", write: { origin: "agent", scope: "shared", mutability: "editable" }, actor: "agent" });
  assert.equal(rejected.accepted, false, "shared 是团队一致面，仍受 scope 边界约束");
});

test("mutability=owner-only 下 agent 写落待审，owner 直接接受", () => {
  const agent = evaluateCapabilityWrite({ mode: "agent-decides", write: { origin: "evolved", scope: "local", mutability: "owner-only" }, actor: "agent" });
  assert.equal(agent.accepted, false);
  assert.equal(agent.needsApproval, true);
  const owner = evaluateCapabilityWrite({ mode: "manual", write: { origin: "evolved", scope: "local", mutability: "owner-only" }, actor: "human" });
  assert.equal(owner.accepted, true);
});

test("正交性：同一 origin 下不同 mutability 给出不同判定；缺省 pack 仍拒", () => {
  const write = { origin: "pack", scope: "local" };
  assert.equal(evaluateCapabilityWrite({ mode: "agent-decides", write }).accepted, false, "无 mutability 的 pack 条目仍拒");
  assert.equal(evaluateCapabilityWrite({ mode: "agent-decides", write: { ...write, mutability: "locked" } }).accepted, false);
  assert.equal(evaluateCapabilityWrite({ mode: "agent-decides", write: { ...write, mutability: "editable" } }).accepted, true);
});

// MCP 面解析（fix-capability-mcp-unresolved / fix-capability-user-local-mcp）：
// 声明 server 按 registry 索引 + 本地绑定 roster 解析。索引缺席 = local-binding
// 语义，但市场进程读不到用户 cell 的 extension_configs，所以缺席只能报「未知」
// （local-unverified）；只有索引显式 enabled:false 才是「确定缺失」。
const mcpOnly = (name) => ({
  name: "t", visibility: "public",
  mcpServers: [{ registryName: name, allowTools: ["x"] }],
  agents: [{ id: "a1", resources: { mcpServers: [name] } }],
});

test("MCP: 索引中存在 ⇒ resolved（正例）", () => {
  const index = new Map([["srv1", { toolList: ["x"] }]]);
  const r = deriveCapabilities(M, { scope: "pack", serverIndex: index, localBindings: new Set() });
  assert.deepEqual(r.mcp.resolved.map((e) => e.name), ["srv1"]);
  assert.deepEqual(r.mcp.unresolved, []);
  assert.equal(r.mcp.resolution, "ok");
});

test("MCP: 本地绑定（chatwoot/fd-memory 类）索引缺席 ⇒ resolved，不假阳", () => {
  const index = new Map([["other", { toolList: [] }]]);
  const r = deriveCapabilities(mcpOnly("chatwoot"), { scope: "pack", serverIndex: index, localBindings: new Set(["chatwoot"]) });
  assert.deepEqual(r.mcp.resolved.map((e) => e.name), ["chatwoot"]);
  assert.deepEqual(r.mcp.unresolved, []);
});

test("MCP: 索引非空且缺席 ⇒ 未知（可能是已删除，也可能是用户本地安装）", () => {
  const index = new Map([["other", { toolList: [] }]]);
  const r = deriveCapabilities(mcpOnly("gone"), { scope: "pack", serverIndex: index, localBindings: new Set(["chatwoot"]) });
  assert.deepEqual(r.mcp.resolved, []);
  assert.deepEqual(r.mcp.unresolved, [{ name: "gone", reason: "local-unverified" }]);
});

test("MCP: 索引中停用 ⇒ unresolved", () => {
  const index = new Map([["srv1", { toolList: ["x"], enabled: false }]]);
  const r = deriveCapabilities(M, { scope: "pack", serverIndex: index, localBindings: new Set() });
  assert.deepEqual(r.mcp.resolved, []);
  assert.deepEqual(r.mcp.unresolved, [{ name: "srv1", reason: "server-unavailable" }]);
});

test("MCP: 索引不可达（显式 null）⇒ 非本地项未知，不静默 resolved", () => {
  const r = deriveCapabilities(M, { scope: "pack", serverIndex: null, localBindings: new Set() });
  assert.equal(r.mcp.resolution, "unavailable");
  assert.deepEqual(r.mcp.resolved, []);
  assert.deepEqual(r.mcp.unresolved, [{ name: "srv1", reason: "local-unverified" }]);
});

test("MCP: 空 Map 只判非本地项未知，本地绑定仍 resolved（对齐 b）", () => {
  const local = deriveCapabilities(mcpOnly("chatwoot"), { scope: "pack", serverIndex: new Map(), localBindings: new Set(["chatwoot"]) });
  assert.deepEqual(local.mcp.resolved.map((e) => e.name), ["chatwoot"]);
  assert.deepEqual(local.mcp.unresolved, []);
  const registryOnly = deriveCapabilities(mcpOnly("registry-only"), { scope: "pack", serverIndex: new Map(), localBindings: new Set() });
  assert.deepEqual(registryOnly.mcp.unresolved, [{ name: "registry-only", reason: "local-unverified" }]);
});

test("MCP: 未接线的调用方（缺省）保持既往 resolved（向后兼容）", () => {
  const r = deriveCapabilities(M, { scope: "pack" });
  assert.deepEqual(r.mcp.resolved.map((e) => e.name), ["srv1"]);
  assert.deepEqual(r.mcp.unresolved, []);
  assert.equal(r.mcp.resolution, "unknown");
  assert.deepEqual(r.skills.resolved.map((s) => s.name), ["a", "b"]);
});

test("MCP unresolved 独立于 capabilities；形状与 skills 对齐", () => {
  const r = deriveCapabilities(M, { scope: "pack", serverIndex: new Map(), localBindings: new Set() });
  assert.ok(Array.isArray(r.mcp.resolved));
  assert.ok(Array.isArray(r.mcp.unresolved));
  assert.ok(Object.hasOwn(r.mcp, "declared"));
  assert.ok(r.capabilities.every((c) => c.kind !== "mcp"));
});

// 市场进程（gateway/index.js）不持有任何用户数据：用户本地安装的 MCP 行落在
// 各自 cell 的 extension_configs 表里，市场读不到。所以「索引缺席」不能断言
// 服务已删除——它也可能是某台机器上的本地安装。只有索引**显式**说停用才是
// 「确定缺失」。这条区分必须进推导，否则用户本地 MCP 永远显示为 unavailable。
test("MCP: 用户本地安装（市场读不到的行）索引缺席 ⇒ 未知，不是确定缺失", () => {
  const index = new Map([["other", { toolList: [] }]]);
  const r = deriveCapabilities(mcpOnly("my-machine-mcp"), { scope: "pack", serverIndex: index, localBindings: new Set(["chatwoot"]) });
  assert.deepEqual(r.mcp.resolved, []);
  assert.deepEqual(r.mcp.unresolved, [{ name: "my-machine-mcp", reason: "local-unverified" }]);
});

test("MCP: 索引中显式停用 ⇒ 确定缺失（server-unavailable）", () => {
  const index = new Map([["srv1", { toolList: ["x"], enabled: false }]]);
  const r = deriveCapabilities(M, { scope: "pack", serverIndex: index, localBindings: new Set() });
  assert.deepEqual(r.mcp.unresolved, [{ name: "srv1", reason: "server-unavailable" }]);
});

test("MCP: 索引不可达 ⇒ 未知（不是确定缺失）", () => {
  const r = deriveCapabilities(M, { scope: "pack", serverIndex: null, localBindings: new Set() });
  assert.deepEqual(r.mcp.unresolved, [{ name: "srv1", reason: "local-unverified" }]);
  assert.equal(r.mcp.resolution, "unavailable");
});

test("本地绑定 roster 覆盖真实名字：bundled starter 与 fd-memory（平台内置）", async () => {
  const { localBindingServerNames } = await import("../lib/local-binding-servers.js");
  const names = localBindingServerNames();
  assert.equal(names.has("chatwoot"), false, "已退役的 chatwoot 不应再进 roster");
  assert.ok(names.has("fd-memory"), "平台内置 fd-memory 必须在 roster");
  assert.ok(names.has("actions"), "平台内置 actions 必须在 roster");
});
