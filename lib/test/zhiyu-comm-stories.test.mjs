// 验收 zhiyu-communication 两条 ready 无 change 故事的行为场景（真子进程跑仓内既有 HTTP+SQLite 探针）：
// - us-zc-one-table.A1：站内 + IM 群桥消息归并到同一在场主体，回复从正确渠道返回
// - us-zc-one-table.A2：渠道桥断连 → 明确标注不可达（503 retryable），不用站内冒充 IM；出站失败记系统事件
// - us-zc-no-duplicate.A1：同 binding + 同 messageId 重投两次 → 第二次去重，只产生一次处理与一次回复
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SCRIPT = path.join(ROOT, "scripts", "test-zhiyu-comm-stories.mjs");

function runScenario(story, scenario) {
  return spawnSync(process.execPath, [SCRIPT, "--story", story, "--scenario", scenario], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 90000,
  });
}

test("us-zc-one-table.A1：站内 + IM 同一在场，回复双面一致", () => {
  const r = runScenario("us-zc-one-table", "A1");
  assert.equal(r.status, 0, r.stderr || r.stdout);
  assert.match(r.stdout, /^pass us-zc-one-table\.A1: /m);
  assert.match(r.stdout, /同一房间时间线含站内\+IM 消息/);
  assert.match(r.stdout, /站内\/IM 双面一致/);
});

test("us-zc-one-table.A2：渠道桥断连 → 标注不可达，不用站内冒充 IM", () => {
  const r = runScenario("us-zc-one-table", "A2");
  assert.equal(r.status, 0, r.stderr || r.stdout);
  assert.match(r.stdout, /^pass us-zc-one-table\.A2: /m);
  assert.match(r.stdout, /bridge_unreachable/);
  assert.match(r.stdout, /503/);
  assert.match(r.stdout, /0 次站内冒充/);
});

test("us-zc-no-duplicate.A1：同 binding + messageId 重投只处理一次", () => {
  const r = runScenario("us-zc-no-duplicate", "A1");
  assert.equal(r.status, 0, r.stderr || r.stdout);
  assert.match(r.stdout, /^pass us-zc-no-duplicate\.A1: /m);
  assert.match(r.stdout, /duplicate/);
  assert.match(r.stdout, /IM 席位 1/);
});
