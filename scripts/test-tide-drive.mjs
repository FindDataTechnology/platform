// tide drive 规划器判据（criterion-must-fire-on-real-data）：用真实形状样本
// 对拍 planRound 的每条 skip/launch 规则，正负例各一。
import test from "node:test";
import assert from "node:assert/strict";
const { planRound } = await import("/Users/chengsishi/finddata/paas-tide/scripts/tide-drive.mjs");

test("已归档 change 绝不出现在计划里（正例：bel 形态）", () => {
  const { launch, skip } = planRound({
    changes: [{ changeId: "tide-browser-evidence-live", archived: "2026-12-12-tide-browser-evidence-live", cards: [{ taskId: "bl-tide-browser-evidence-live--merge", status: "ready", kind: "review" }] }],
  });
  assert.equal(launch.length, 0);
  assert.match(skip[0].reason, /archived/);
});

test("merge 到期 + admit 过 → steward 模式（不是 pool）", () => {
  const { launch } = planRound({
    changes: [{ changeId: "demo", admitOk: true, cards: [{ taskId: "bl-demo--merge", status: "ready", kind: "review" }] }],
  });
  assert.equal(launch.length, 1);
  assert.equal(launch[0].mode, "steward");
});

test("有实施卡在等 → pool 模式（负例：不因 merge 卡 pending 而误判 steward）", () => {
  const { launch } = planRound({
    changes: [{ changeId: "demo", admitOk: false, cards: [
      { taskId: "bl-demo--1.1", status: "ready", kind: "implement" },
      { taskId: "bl-demo--merge", status: "queued", kind: "review" },
    ] }],
  });
  assert.equal(launch.length, 1);
  assert.equal(launch[0].mode, "pool");
});

test("只剩 merge 卡但 admit 不过 → skip（等前置/等 ci，不烧槽）", () => {
  const { launch, skip } = planRound({
    changes: [{ changeId: "demo", admitOk: false, cards: [{ taskId: "bl-demo--merge", status: "offered", kind: "review" }] }],
  });
  assert.equal(launch.length, 0);
  assert.match(skip[0].reason, /steward\/CI/);
});

test("空池 → 空计划（负例：无活可派不是错误）", () => {
  const { launch, skip } = planRound({ changes: [] });
  assert.deepEqual(launch, []);
  assert.deepEqual(skip, []);
});
