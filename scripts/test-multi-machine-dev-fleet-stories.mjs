#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// multi-machine-dev-fleet 故事场景判据（openspec:
// multi-machine-dev-fleet-facet-dispatch-evidence / multi-machine-dev-fleet-lease-reclaim-evidence）。
//
// us-mm-facet-dispatch（facet 跨节点派发 tide 卡）：
//   A1  节点注册表含在线节点与其 harness 能力时，派一张 implement 卡到 xinru2-win：
//       卡在共享 tide 台账 claim 为该节点，并在该机 worktree 产生真实交付提交
//   A2  目标节点离线或缺少卡声明的 harness 时派发：卡保持 offered 并记
//       node_unavailable / capability_missing，负例=静默改派到本机
//
// us-mm-lease-reclaim（节点租约与掉线回收）：
//   A1  某节点心跳超过 lease 且卡仍 running：回收器扫描台账后该卡转 offered 并记
//       node_lease_expired，原机器恢复后不得重复交付（迟到 settle/heartbeat 被拒，
//       重派是新的 attempt）
//   A2  节点心跳正常且持续产出 task_events：回收器扫描后卡保持 running，
//       负例=按固定运行时长误杀长跑验证卡
//
// 判据不读静态文案：逐场景真跑对应测试文件的顶层用例（facet/tide-node-dispatch.test.mjs
// 用真实 express 路由 + 共享 wave 台账 + facet work 节点注册表 + 真 git worktree；
// lib/node-lease-reclaim.test.js 用真实 sqlite wave 台账 + facet work 节点注册表）。
//
// 用法：node scripts/test-multi-machine-dev-fleet-stories.mjs --story <storyId> --scenario A1|A2 | --all
// 退出码：0=pass｜1=fail（具名，含未知故事/场景）

import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const arg = (n) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] ?? null : null;
};
const story = arg("story");
const scenario = arg("scenario");
const all = process.argv.includes("--all");

const fail = (label, msg) => {
  console.error(`fail ${label}: ${msg}`);
  process.exit(1);
};

// 每个故事绑定一个真跑测试文件；每个场景的 pattern 只匹配该场景的顶层用例，
// minPass 是期望通过条数，names 是必须出现在 TAP ok 行的用例名。
const STORY_SPECS = {
  "us-mm-facet-dispatch": {
    testFile: "facet/tide-node-dispatch.test.mjs",
    scenarios: {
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
    },
  },
  "us-mm-lease-reclaim": {
    testFile: "lib/node-lease-reclaim.test.js",
    scenarios: {
      A1: {
        pattern: "^A1:",
        minPass: 2,
        names: [
          "A1: dead node's running card → offered + node_lease_expired; online node's card untouched",
          "A1: recovered original machine cannot deliver twice — late writes refused, re-dispatch is a new attempt",
        ],
        evidence:
          "共享 work 节点注册表判 xinru2-win 心跳 stale（heartbeatAt=T0，now=T0+180001ms）、win-chengsi online；回收器扫描真实 sqlite wave 台账后 dead node 的 running 卡转 offered、清 leaseOwner/heartbeat/assignTo、唯一 node_lease_expired 事件（nodeId=xinru2-win, leaseMs=180000）与 task.transition running→offered(reason=node_lease_expired)，活动 claim 以 close_reason=node_lease_expired 关闭，在线卡保持 running 且无回收事件，二次扫描幂等 count=0；原机器恢复后 late settle=claim_not_active、late heartbeat=not_active，重派到 win-chengsi 为 attempt 2，原机器再 settle/heartbeat=not_holder，仅新持有者结算被接受",
      },
      A2: {
        pattern: "^A2:",
        minPass: 1,
        names: ["A2: heartbeat normal + continuous task_events keeps long-running verification card running (no fixed-time kill)"],
        evidence:
          "真实 sqlite 台账上验证卡运行 2 小时（远超 NODE_LEASE_MS=180000ms）：节点注册表心跳、claim heartbeat 与 119 条 task.convergence 事件持续流动，回收器扫描 count=0、卡保持 running、无 node_lease_expired 事件、kept.reason=node_heartbeat_ok；另一张仅靠新鲜 task_events 的卡在无注册表/claim lease 过期时仍以 task_events_active 保住 running，带注册表时同样 count=0",
      },
    },
  },
};

const STORIES = Object.keys(STORY_SPECS);
if (!all && (!story || !scenario)) {
  console.error(`usage: node scripts/test-multi-machine-dev-fleet-stories.mjs --story <${STORIES.join("|")}> --scenario A1|A2 | --all`);
  // 单元分片会按 test-*.mjs 收集并无参运行：那不是失败。
  process.exit(0);
}

function runScenario(storyId, scenarioId) {
  const label = `${storyId}.${scenarioId}`;
  const storySpec = STORY_SPECS[storyId];
  if (!storySpec) {
    fail(label, `未知故事「${storyId}」（已知：${STORIES.join(", ")}）`);
  }
  const spec = storySpec.scenarios[scenarioId];
  if (!spec) fail(label, `未知场景（已知：${Object.keys(storySpec.scenarios).join(", ")}）`);
  const testFile = storySpec.testFile;
  const res = spawnSync(
    process.execPath,
    ["--test", "--test-reporter=tap", "--test-name-pattern", spec.pattern, testFile],
    { cwd: ROOT, encoding: "utf8", timeout: 120_000, env: process.env },
  );
  if (res.error) fail(label, `无法启动 node --test：${res.error.message}`);
  const out = `${res.stdout ?? ""}\n${res.stderr ?? ""}`;
  if (res.status !== 0) {
    const tail = out.trim().split("\n").slice(-8).join(" | ");
    fail(label, `node --test ${testFile}（--test-name-pattern "${spec.pattern}"）退出 ${res.status}：${tail}`);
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
  return `${spec.evidence}（真跑 ${testFile} --test-name-pattern "${spec.pattern}"：tests ${tests} / pass ${pass} / fail ${failed}）`;
}

if (all) {
  for (const storyId of STORIES) {
    for (const scenarioId of Object.keys(STORY_SPECS[storyId].scenarios)) {
      console.log(`pass ${storyId}.${scenarioId}: ${runScenario(storyId, scenarioId)}`);
    }
  }
  process.exit(0);
}
console.log(`pass ${story}.${scenario}: ${runScenario(story, scenario)}`);