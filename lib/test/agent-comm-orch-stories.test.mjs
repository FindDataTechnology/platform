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
