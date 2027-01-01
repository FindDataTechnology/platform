// ── test-implementer-baseline-dirt: 基线内的白名单脏文件=本卡上一轮的产物 ─────
//
// 2026-12-22 实测形态：lane worktree 被复用，上一轮留下的未提交白名单文件在
// 本轮派发时进了 baseline（派发快照），于是 collectRoleProductEvidence 把它们
// 全部滤掉 → roleProductProbe 判「什么都没交」→ 卡被改判 failed(role_product_missing)
// 再 requeue，死循环不止。planDeliveryCommit 早就有同一个教训（1024 行注释），
// 探针必须与交付收集器同一把尺子。
import test from "node:test";
import assert from "node:assert/strict";

const { collectRoleProductEvidence, roleProductProbe } = await import("./tide-run-backlog.mjs");

const cwd = "/nonexistent-lane"; // readDirty 注入夹具，不读盘
const task = {
  changeId: "tide-dashboard-story-evidence-batch1",
  baseSha: "9575f753ff551685f158830c46a7d36f6c5dc678",
  fileWhitelist: ["product-blueprints/tide-dashboard.yaml"],
};

function evidenceFor(dirty, baselineList) {
  return collectRoleProductEvidence({
    role: "tide-implementer",
    taskId: "bl-x--1.1",
    cwd,
    task,
    baseline: baselineList,
    readDirty: () => dirty,
    exec: () => task.baseSha, // HEAD 停在基线（rev-parse HEAD）
  });
}

test("基线内但白名单内的脏文件 → 算产物（上一轮遗留的未提交交付）", () => {
  const ev = evidenceFor(
    ["product-blueprints/tide-dashboard.yaml"],
    ["product-blueprints/tide-dashboard.yaml"],
  );
  const v = roleProductProbe({ role: "tide-implementer", taskId: "bl-x--1.1", evidence: ev });
  assert.equal(v.status, "pass", `基线内白名单脏文件应算交付，实测 reason: ${v.reason}`);
  assert.equal(v.evidence.via, "worktree_files");
});

test("基线内白名单外的脏文件 → 仍被滤掉（共享树污染面不许洗白）", () => {
  const ev = evidenceFor(
    ["web/src/styles/globals.css"],
    ["web/src/styles/globals.css"],
  );
  const v = roleProductProbe({ role: "tide-implementer", taskId: "bl-x--1.1", evidence: ev });
  assert.equal(v.status, "fail", "基线内白名单外文件不算本卡产物");
});

test("change 自身目录（tasks.md 那一面）永远在范围里", () => {
  const ev = evidenceFor(
    ["openspec/changes/tide-dashboard-story-evidence-batch1/tasks.md"],
    ["openspec/changes/tide-dashboard-story-evidence-batch1/tasks.md"],
  );
  const v = roleProductProbe({ role: "tide-implementer", taskId: "bl-x--1.1", evidence: ev });
  assert.equal(v.status, "pass");
});

test("基线与白名单都拿不到 → 判不了（unknown 不当 fail）", () => {
  const ev = collectRoleProductEvidence({
    role: "tide-implementer",
    taskId: "bl-x--1.1",
    cwd,
    task: { ...task, fileWhitelist: [] },
    baseline: [],
    readDirty: () => { throw new Error("git status failed"); },
    exec: () => { throw new Error("no head"); },
  });
  const v = roleProductProbe({ role: "tide-implementer", taskId: "bl-x--1.1", evidence: ev });
  assert.equal(v.status, "unknown");
});
