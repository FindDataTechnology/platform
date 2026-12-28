#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// multi-machine-dev-fleet 故事场景判据（openspec: multi-machine-dev-fleet-facet-dispatch-evidence）。
//
// us-mm-facet-dispatch（facet 跨节点派发 tide 卡）：
//   A1  节点注册表含在线节点与其 harness 能力时，派一张 implement 卡到 xinru2-win：
//       卡在共享 tide 台账 claim 为该节点，并在该机 worktree 产生真实交付提交
//   A2  目标节点离线或缺少卡声明的 harness 时派发：卡保持 offered 并记
//       node_unavailable / capability_missing，负例=静默改派到本机
//
// 判据不读静态文案：逐场景真跑 facet/tide-node-dispatch.test.mjs 的对应用例
// （真实 express 路由 + 共享 wave 台账 + facet work 节点注册表 + 目标节点真 git worktree）。
//
// 用法：node scripts/test-multi-machine-dev-fleet-stories.mjs --story us-mm-facet-dispatch --scenario A1|A2 | --all
// 退出码：0=pass｜1=fail（具名）｜2=用法/未知场景

import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const STORY = "us-mm-facet-dispatch";
const TEST_FILE = "facet/tide-node-dispatch.test.mjs";

const arg = (n) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] ?? null : null;
};
const story = arg("story");
const scenario = arg("scenario");
const all = process.argv.includes("--all");
if (!all && (!story || !scenario)) {
  console.error(`usage: node scripts/test-multi-machine-dev-fleet-stories.mjs --story ${STORY} --scenario A1|A2 | --all`);
  // 单元分片会按 test-*.mjs 收集并无参运行：那不是失败。
  process.exit(0);
}

const fail = (label, msg) => {
  console.error(`fail ${label}: ${msg}`);
  process.exit(1);
};

// 每个场景真跑的用例：pattern 只匹配该场景的顶层用例；minPass 是期望通过条数。
const SCENARIOS = {
  A1: {
    pattern: "^A1:",
    minPass: 1,
    names: ["A1: implement card dispatched to xinru2-win is claimed by that node and commits in its worktree"],
    evidence:
      "registry lists online xinru2-win（harness=doubao-cdp, capabilities windows+doubao-cdp）; POST /api/facet/tide-dispatch/cards 把 implement 卡 offered 并 assignTo=xinru2-win; 节点 tick 在共享 tide 台账 claim 为 agent=xinru2-win; 目标节点真 git worktree（分支 tide-node/xinru2-win/impl-a1）产生交付提交，本机无 claim",
  },
  A2: {
    pattern: "^A2:",
    minPass: 2,
    names: [
      "A2: offline target keeps the card offered with node_unavailable and never falls back locally",
      "A2: node lacking the card-declared harness keeps it offered with capability_missing; no local claim",
    ],
    evidence:
      "离线/陈旧节点 → 409 node_unavailable（卡保持 offered、assignTo=xinru2-win、落 node_unavailable 事件、无 task.claimed、不静默改派到 chengsi 或本机）; 节点缺卡声明的 harness → 409 capability_missing（卡保持 offered、落 capability_missing 事件、节点 tick 跳过、只有显式改派才换节点）",
  },
};

function runScenario(scenarioId) {
  const label = `${STORY}.${scenarioId}`;
  const spec = SCENARIOS[scenarioId];
  if (!spec) fail(label, `未知场景（已知：${Object.keys(SCENARIOS).join(", ")}）`);
  const res = spawnSync(
    process.execPath,
    ["--test", "--test-reporter=tap", "--test-name-pattern", spec.pattern, TEST_FILE],
    { cwd: ROOT, encoding: "utf8", timeout: 120_000, env: process.env },
  );
  if (res.error) fail(label, `无法启动 node --test：${res.error.message}`);
  const out = `${res.stdout ?? ""}\n${res.stderr ?? ""}`;
  if (res.status !== 0) {
    const tail = out.trim().split("\n").slice(-8).join(" | ");
    fail(label, `node --test ${TEST_FILE}（--test-name-pattern "${spec.pattern}"）退出 ${res.status}：${tail}`);
  }
  const num = (field) => {
    const m = out.match(new RegExp(`^# ${field} (\\d+)$`, "m"));
    return m ? Number(m[1]) : null;
  };
  const tests = num("tests");
  const pass = num("pass");
  const failed = num("fail");
  if (tests === null || pass === null || failed === null) fail(label, "TAP 汇总行缺失（无法确认真跑了用例）");
  if (failed !== 0) fail(label, `有 ${failed} 条用例失败`);
  if (pass < spec.minPass) fail(label, `只通过 ${pass} 条（期望 ≥${spec.minPass} 条，pattern=${spec.pattern}）`);
  const lines = out.split("\n");
  for (const name of spec.names) {
    if (!lines.some((l) => l.startsWith("ok ") && l.includes(name))) {
      fail(label, `期望通过的用例不在 TAP 输出里：${name}`);
    }
  }
  return `${spec.evidence}（真跑 ${TEST_FILE} --test-name-pattern "${spec.pattern}"：tests ${tests} / pass ${pass} / fail ${failed}）`;
}

if (all) {
  for (const id of Object.keys(SCENARIOS)) {
    console.log(`pass ${STORY}.${id}: ${runScenario(id)}`);
  }
  process.exit(0);
}
if (story !== STORY) fail(`${story}.${scenario}`, `未知故事「${story}」（本探针只覆盖 ${STORY}）`);
console.log(`pass ${story}.${scenario}: ${runScenario(scenario)}`);