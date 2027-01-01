// 验收 agent-communication 领域编排的三条闭环/负例场景（真子进程跑仓内既有的领域编排场景巡检脚本）：
// - acc-agent-communication-orch-2：未落 pattern 模块 → 批次验收如实报 gap，不冒充 implemented
// - acc-agent-communication-pkt-2：真实计划 0 冲突；合成 story 重叠/分片重复冲突被检出
// - acc-agent-communication-iter-2：编排评估如实记 gap 进入下一轮
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SCRIPT = path.join(ROOT, "scripts", "test-domain-orchestration-stories.mjs");

function runScenario(story, scenario) {
  return spawnSync(process.execPath, [SCRIPT, "--story", story, "--scenario", scenario], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 60000,
  });
}

test("acc-agent-communication-orch-2：编排模块缺失 → 批次验收如实报 gap，不把 scaffold 当 implemented", () => {
  const r = runScenario("us-agent-communication-orchestration-loop", "acc-agent-communication-orch-2");
  assert.equal(r.status, 0, r.stderr || r.stdout);
  assert.match(r.stdout, /^pass us-agent-communication-orchestration-loop\.acc-agent-communication-orch-2: /m);
  assert.match(r.stdout, /范式门如实报 gap/);
  assert.match(r.stdout, /不冒充 implemented/);
});

test("acc-agent-communication-pkt-2：真实计划 0 冲突，合成冲突被检出（story 重叠 + 分片重复）", () => {
  const r = runScenario("us-agent-communication-acp-packet-parallel", "acc-agent-communication-pkt-2");
  assert.equal(r.status, 0, r.stderr || r.stdout);
  assert.match(r.stdout, /^pass us-agent-communication-acp-packet-parallel\.acc-agent-communication-pkt-2: /m);
  assert.match(r.stdout, /真实计划 0 冲突/);
  assert.match(r.stdout, /合成冲突被检出/);
  assert.match(r.stdout, /分片重复/);
});

test("acc-agent-communication-iter-2：未闭合缺口如实标 gap 进入下一轮", () => {
  const r = runScenario("us-agent-communication-evidence-self-iteration", "acc-agent-communication-iter-2");
  assert.equal(r.status, 0, r.stderr || r.stdout);
  assert.match(r.stdout, /^pass us-agent-communication-evidence-self-iteration\.acc-agent-communication-iter-2: /m);
  assert.match(r.stdout, /如实记 gap/);
  assert.match(r.stdout, /domain-pinned/);
  assert.match(r.stdout, /3 条长程故事 \+ \d+ 条绑定/);
});

test("acc-agent-communication-orch-1：Goal Loop 切出 7 个互不重叠工作包，每包 ≥2 条验收命令且批次 CI 留精确 SHA", () => {
  const r = runScenario("us-agent-communication-orchestration-loop", "acc-agent-communication-orch-1");
  assert.equal(r.status, 0, r.stderr || r.stdout);
  assert.match(r.stdout, /^pass us-agent-communication-orchestration-loop\.acc-agent-communication-orch-1: /m);
  assert.match(r.stdout, /切出 7 个互不重叠工作包/);
  assert.match(r.stdout, /每包 ≥2 条验收命令/);
  assert.match(r.stdout, /batch-ci-release@1/);
});

test("acc-agent-communication-pkt-1：7 包各占独立槽位，全局上限 18 不超发", () => {
  const r = runScenario("us-agent-communication-acp-packet-parallel", "acc-agent-communication-pkt-1");
  assert.equal(r.status, 0, r.stderr || r.stdout);
  assert.match(r.stdout, /^pass us-agent-communication-acp-packet-parallel\.acc-agent-communication-pkt-1: /m);
  assert.match(r.stdout, /7 包占 7 个互不重复槽位（上限 18）/);
});

test("acc-agent-communication-iter-1：20 条绑定全部指向真实存在测试文件，本场景已登记", () => {
  const r = runScenario("us-agent-communication-evidence-self-iteration", "acc-agent-communication-iter-1");
  assert.equal(r.status, 0, r.stderr || r.stdout);
  assert.match(r.stdout, /^pass us-agent-communication-evidence-self-iteration\.acc-agent-communication-iter-1: /m);
  assert.match(r.stdout, /20 条绑定全部指向真实测试文件/);
  assert.match(r.stdout, /本场景已登记/);
});
