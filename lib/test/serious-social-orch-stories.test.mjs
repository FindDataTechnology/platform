// 验收 serious-social 领域编排的三条闭环/负例场景（真子进程跑仓内既有的领域编排场景巡检脚本）：
// - acc-serious-social-orch-2：长程编排闭环——9 个模块的 22 条仓内证据落盘、能力绑定在册、范式门 7/7 pass
// - acc-serious-social-pkt-2：工作包并行派发的冲突闸——真实计划 0 冲突；合成 story 重叠/分片重复冲突被检出
// - acc-serious-social-iter-2：自迭代——编排评估全绿，3 条长程故事 + 3 条绑定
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

test("acc-serious-social-orch-2：长程编排闭环的证据落盘/能力绑定/范式门全绿", () => {
  const r = runScenario("us-serious-social-orchestration-loop", "acc-serious-social-orch-2");
  assert.equal(r.status, 0, r.stderr || r.stdout);
  assert.match(r.stdout, /^pass us-serious-social-orchestration-loop\.acc-serious-social-orch-2: /m);
  assert.match(r.stdout, /9 个模块的 22 条本仓证据全部落盘/);
  assert.match(r.stdout, /能力绑定全部在册/);
  assert.match(r.stdout, /范式门 7\/7 pass/);
});

test("acc-serious-social-pkt-2：真实计划 0 冲突，合成冲突被检出（story 重叠 + 分片重复）", () => {
  const r = runScenario("us-serious-social-acp-packet-parallel", "acc-serious-social-pkt-2");
  assert.equal(r.status, 0, r.stderr || r.stdout);
  assert.match(r.stdout, /^pass us-serious-social-acp-packet-parallel\.acc-serious-social-pkt-2: /m);
  assert.match(r.stdout, /真实计划 0 冲突/);
  assert.match(r.stdout, /合成冲突被检出/);
  assert.match(r.stdout, /分片重复/);
});

test("acc-serious-social-iter-2：编排评估全绿并记 3 条长程故事 + 3 条绑定", () => {
  const r = runScenario("us-serious-social-evidence-self-iteration", "acc-serious-social-iter-2");
  assert.equal(r.status, 0, r.stderr || r.stdout);
  assert.match(r.stdout, /^pass us-serious-social-evidence-self-iteration\.acc-serious-social-iter-2: /m);
  assert.match(r.stdout, /编排评估 全绿/);
  assert.match(r.stdout, /3 条长程故事 \+ 3 条绑定/);
});
