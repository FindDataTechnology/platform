import assert from "node:assert/strict";
import test from "node:test";
import {
  DOMAIN_ORCHESTRATION_PLAN_SCHEMA,
  DOMAIN_ORCHESTRATION_SCHEMA,
  evaluateAllDomains,
  evaluateDomainOrchestration,
  loadOrchestrationBindings,
  loadOrchestrationMap,
  planDomainOrchestration,
} from "./domain-orchestration.js";

const root = process.cwd();

test("领域编排解决模式：17 个 pinned 领域全部通过 6 项确定性检查", () => {
  const report = evaluateAllDomains({ root });
  assert.equal(report.schema, DOMAIN_ORCHESTRATION_SCHEMA);
  assert.equal(report.domains, 17);
  assert.equal(report.ok, 17);
  assert.equal(report.gap, 0);
  assert.equal(report.checksPass, report.checksTotal);
  assert.equal(report.manifestOk, true);
  assert.ok(report.manifestBindings >= 170);
});

test("每个领域的长程编排故事与 verification/bindings 分片真实可解析", () => {
  const manifest = loadOrchestrationBindings({ root });
  assert.equal(manifest.ok, true, manifest.errors.join("\n"));
  const seenScenario = new Set();
  for (const b of manifest.bindings) {
    const key = `${b.blueprintRel}\0${b.story}\0${b.scenario}`;
    assert.equal(seenScenario.has(key), false, `重复场景绑定：${key}`);
    seenScenario.add(key);
    assert.ok(Array.isArray(b.tests) && b.tests.length > 0);
  }
  for (const { domain } of loadOrchestrationMap({ root })) {
    const result = evaluateDomainOrchestration(domain, { root, bindings: manifest });
    assert.equal(result.ok, true, `${domain}: ${result.gaps.join(", ")}`);
    assert.ok(result.stories.length >= 3, `${domain} 长程编排 ready 故事不足`);
    assert.ok(result.bindings.length >= 2, `${domain} 场景级验证绑定不足`);
    assert.ok(result.solutionInstance, `${domain} 缺 solution-design 实例`);
    assert.ok(result.gates.length > 0 && result.gates.every((g) => g.status === "pass"));
  }
});

test("18 槽 ACP 工作包规划：所有权互不重叠且带确定性验收命令", () => {
  const plan = planDomainOrchestration("bench", { root, maxSlots: 18 });
  assert.equal(plan.schema, DOMAIN_ORCHESTRATION_PLAN_SCHEMA);
  assert.equal(plan.ok, true);
  assert.ok(plan.packetCount >= 3 && plan.packetCount <= 18);
  const stories = new Set();
  const fragments = new Set();
  for (const pkt of plan.packets) {
    assert.ok(pkt.verifyCommands.length >= 2);
    for (const s of pkt.owns.stories) {
      assert.equal(stories.has(s), false, `重复故事所有权：${s}`);
      stories.add(s);
    }
    assert.equal(fragments.has(pkt.owns.bindingFragment), false);
    fragments.add(pkt.owns.bindingFragment);
  }
});

test("负例：未知领域与槽位上限如实判红，不伪报 OK", () => {
  const unknown = evaluateDomainOrchestration("no-such-domain", { root });
  assert.equal(unknown.ok, false);
  assert.ok(unknown.gaps.includes("domain-pinned"));
  const capped = planDomainOrchestration("bench", { root, maxSlots: 1 });
  assert.equal(capped.packetCount, 1);
  assert.ok(capped.remaining > 0);
});
