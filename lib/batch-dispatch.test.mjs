// lib/batch-dispatch.test.mjs —— tide-batch-dispatch 1.2 派发接线红绿对照。
// 验收：drive-dispatches-batches（node --test lib/batch-dispatch.test.mjs）。
// 接线层在 scripts/tide-drive.mjs::planDispatchBatches（纯函数），聚批与批级
// harness 判据在 lib/batch-plan.js（1.1 交付）；这里用固定台账 fixture 做
// A/B 两跑比对：TIDE_BATCH_DISPATCH=0（切批前）planned[] 逐项
// {changeId,mode,priority} 逐值相等；切批后同批一次 lane（--changes 带批内
// 全部 change，harness 来自 batchHarnessOf）。
import test from "node:test";
import assert from "node:assert/strict";

import { planDispatchBatches, batchChangesArg, batchDispatchEnabled, batchLaneArgs } from "../scripts/tide-drive.mjs";
import { batchHarnessOf } from "./batch-plan.js";

/** 固定台账 fixture：模拟 drive 一轮 planRound 输出的 planned[]（切批前形状）。 */
const FIXTURE = [
  { changeId: "ch-a", mode: "pool", priority: 3, planGaps: [] },
  { changeId: "ch-b", mode: "pool", priority: 2 },
  { changeId: "ch-c", mode: "pool", priority: 1 },
  { changeId: "ch-d", mode: "rework", priority: 0, redo: ["bl-ch-d--1.1"] },
  { changeId: "ch-e", mode: "pool", priority: 0 },
  { changeId: "ch-f", mode: "steward", priority: 0 },
];

const proj = ({ changeId, mode, priority }) => ({ changeId, mode, priority });

/** 最小 implement 卡（与 planCardSpecs 的字段对齐：taskId/kind/files/acceptance/harness）。 */
function impCard(taskId, files = [], acceptance = [], over = {}) {
  return { taskId, kind: "implement", files, acceptance, harness: null, needs: [], ...over };
}

const CARDS = new Map([
  ["ch-a", [impCard("bl-ch-a--1.1", ["a1.js", "a2.js"], ["acc-a"])]],
  ["ch-b", [impCard("bl-ch-b--1.1", ["b1.js"], ["acc-b"])]],
  // ch-c 三判据 → 大卡（acc≥3，isBigCard 口径与 harness-tiering 逐字一致）
  ["ch-c", [impCard("bl-ch-c--1.1", ["c1.js"], ["c1", "c2", "c3"])]],
  // ch-d 是 rework（不参与批）；ch-f 是 steward（不参与批）
  ["ch-d", [impCard("bl-ch-d--1.1", ["d1.js"], ["acc-d"])]],
  // ch-e 与 ch-a 共享 a1.js → 白名单冲突，不合并
  ["ch-e", [impCard("bl-ch-e--1.1", ["a1.js"], ["acc-e"])]],
  ["ch-f", [impCard("bl-ch-f--1.1", ["f1.js"], ["acc-f"])]],
]);

test("TIDE_BATCH_DISPATCH switch: default on, 0/off/false off", () => {
  assert.equal(batchDispatchEnabled({}), true);
  assert.equal(batchDispatchEnabled({ TIDE_BATCH_DISPATCH: "1" }), true);
  assert.equal(batchDispatchEnabled({ TIDE_BATCH_DISPATCH: "0" }), false);
  assert.equal(batchDispatchEnabled({ TIDE_BATCH_DISPATCH: "off" }), false);
  assert.equal(batchDispatchEnabled({ TIDE_BATCH_DISPATCH: "false" }), false);
  assert.equal(batchDispatchEnabled({ TIDE_BATCH_DISPATCH: "no" }), false);
});

test("A/B 负例：切批关闭时 planned[] 逐项 {changeId,mode,priority} 与切批前逐值相等", () => {
  const off = planDispatchBatches({ launches: FIXTURE, cardsByChange: CARDS, enabled: false });
  // planned[] 原样：逐项逐值相等，含 mode/priority 与扩展字段（redo 等）
  assert.deepEqual(off.launches.map(proj), FIXTURE.map(proj));
  assert.deepEqual(off.launches, FIXTURE);
  assert.deepEqual(off.batches, []);
});

test("正例：小 change 同 kind ∧ 同仓 ∧ 白名单互不冲突聚成 1 批；大 change 单走", () => {
  const on = planDispatchBatches({ launches: FIXTURE, cardsByChange: CARDS, enabled: true });
  // 2026-12-20：小 change 合批，大 change 单走。ch-c 是 acc≥3 的大卡 → standalone；
  // ch-a/ch-b/ch-d(rework) 是小卡且白名单不冲突 → 同批；ch-e 白名单冲突、ch-f steward 留 standalone。
  const reworkBatch = on.batches.find((b) => (b.changes ?? []).includes("ch-d"));
  assert.ok(reworkBatch, `rework change 应进批：${JSON.stringify(on.batches.map((b) => b.changes))}`);
  assert.ok(reworkBatch.changes.includes("ch-a"), "rework 与 pool 同白名单不冲突时同批");
  assert.equal(reworkBatch.changes.includes("ch-c"), false, "大卡不得混入小批");
  // rework 批保留逐 change 的 force-redo
  assert.deepEqual(reworkBatch.redoByChange?.["ch-d"], ["bl-ch-d--1.1"]);
  assert.equal(reworkBatch.mode, "rework");
  // 批 lane argv 带 --force-redo
  const argv = batchLaneArgs(reworkBatch, { harness: "doubao", wt: "/wt", slug: "s", fleetTag: "t" });
  assert.ok(argv.includes("--force-redo") && argv.includes("bl-ch-d--1.1"), `argv 应带 force-redo：${argv.join(" ")}`);
  // steward / 大 change / 白名单冲突仍是 standalone
  assert.ok(on.launches.some((p) => p.changeId === "ch-f" && p.mode === "steward"));
  assert.ok(on.launches.some((p) => p.changeId === "ch-c"), "大 change 还原为 standalone launch");
  assert.ok(on.launches.some((p) => p.changeId === "ch-e"));
  assert.deepEqual([...reworkBatch.changes].sort(), ["ch-a", "ch-b", "ch-d"]);
});

test("不同仓的卡不合并（白名单不冲突也拆批）", () => {
  const launches = [
    { changeId: "r-a", mode: "pool", priority: 1, repo: "repo-1" },
    { changeId: "r-b", mode: "pool", priority: 0, repo: "repo-1" },
    { changeId: "r-c", mode: "pool", priority: 0, repo: "repo-2" },
  ];
  const cards = new Map([
    ["r-a", [impCard("bl-r-a--1.1", ["x.js"], ["a"])]],
    ["r-b", [impCard("bl-r-b--1.1", ["y.js"], ["a"])]],
    ["r-c", [impCard("bl-r-c--1.1", ["z.js"], ["a"])]],
  ]);
  const on = planDispatchBatches({ launches, cardsByChange: cards, enabled: true });
  assert.equal(on.batches.length, 1);
  assert.deepEqual(on.batches[0].changes, ["r-a", "r-b"]);
  assert.deepEqual(on.launches.map(proj), [{ changeId: "r-c", mode: "pool", priority: 0 }]);
});

test("批大小上限从预算参数注入（maxBatchSize=2 → [2,2]+standalone 1）", () => {
  const launches = ["a", "b", "c", "d", "e"].map((x) => ({ changeId: `s-${x}`, mode: "pool", priority: 0 }));
  const cards = new Map(launches.map((p) => [p.changeId, [impCard(`bl-${p.changeId}--1.1`, [`${p.changeId}.js`], ["a"])]]));
  const on = planDispatchBatches({ launches, cardsByChange: cards, enabled: true, maxBatchSize: 2 });
  assert.deepEqual(on.batches.map((b) => b.changes), [["s-a", "s-b"], ["s-c", "s-d"]]);
  assert.deepEqual(on.launches.map(proj), [{ changeId: "s-e", mode: "pool", priority: 0 }]);
  assert.equal(batchChangesArg(on.batches[0]), "s-a,s-b");
});

test("批 harness：小卡批缺省走 defaultBatchHarness；大卡按 single 单独走", () => {
  const launches = ["a", "b", "c", "d", "e"].map((x) => ({ changeId: `b-${x}`, mode: "pool", priority: 0 }));
  const cards = new Map([
    ...["a", "b", "c"].map((x) => [`b-${x}`, [impCard(`bl-b-${x}--1.1`, [`${x}1.js`, `${x}2.js`, `${x}3.js`, `${x}4.js`], ["a"])]]), // files≥4 → 大卡
    ...["d", "e"].map((x) => [`b-${x}`, [impCard(`bl-b-${x}--1.1`, [`${x}1.js`], ["a"])]]),
  ]);
  const on = planDispatchBatches({ launches, cardsByChange: cards, enabled: true });
  assert.equal(on.batches.length, 1, "只剩 d/e 两个小 change 成批");
  assert.deepEqual([...on.batches[0].changes].sort(), ["b-d", "b-e"]);
  // 大卡 a/b/c 不能混进小批，各自还原 standalone launch。
  for (const x of ["a", "b", "c"]) assert.ok(on.launches.some((p) => p.changeId === `b-${x}`), `大 change b-${x} 必须 standalone`);
  assert.equal(on.batches[0].harness, "doubao-cdp");
  assert.equal(on.batches[0].via, "default");
  const alt = planDispatchBatches({ launches, cardsByChange: cards, enabled: true, defaultBatchHarness: "codex" });
  assert.equal(alt.batches[0].harness, "codex");
  assert.equal(on.batches[0].harness, batchHarnessOf(on.batches[0].cards).harness);
});

test("大 change 与同域小 change 也不混批（dispatch 层钉住）", () => {
  const launches = [
    { changeId: "big-1", mode: "pool", priority: 0 },
    { changeId: "small-1", mode: "pool", priority: 0 },
    { changeId: "small-2", mode: "pool", priority: 0 },
  ];
  const cards = new Map([
    ["big-1", [impCard("bl-big-1--1.1", ["big1.js"], ["a", "b", "c"])]],
    ["small-1", [impCard("bl-small-1--1.1", ["s1.js"], ["a"])]],
    ["small-2", [impCard("bl-small-2--1.1", ["s2.js"], ["a"])]],
  ]);
  const on = planDispatchBatches({ launches, cardsByChange: cards, enabled: true });
  assert.equal(on.batches.length, 1);
  assert.deepEqual([...on.batches[0].changes].sort(), ["small-1", "small-2"]);
  assert.ok(on.launches.some((p) => p.changeId === "big-1"));
  assert.equal(on.batches.some((b) => b.changes.includes("big-1")), false);
});

test("卡级 declared harness 优先于批决策（整批单 harness）", () => {
  const launches = ["a", "b", "c"].map((x) => ({ changeId: `d-${x}`, mode: "pool", priority: 0 }));
  const cards = new Map([
    ["d-a", [impCard("bl-d-a--1.1", ["a1.js"], ["a"], { harness: "claude" })]],
    ["d-b", [impCard("bl-d-b--1.1", ["b1.js"], ["a"])]],
    ["d-c", [impCard("bl-d-c--1.1", ["c1.js"], ["a"])]],
  ]);
  const on = planDispatchBatches({ launches, cardsByChange: cards, enabled: true });
  assert.equal(on.batches.length, 1);
  assert.equal(on.batches[0].harness, "claude"); // 声明优先（via declared）
  assert.equal(on.batches[0].via, "declared");
});

test("声明 harness 不一致的 change 不合并（各自 standalone）", () => {
  const launches = ["a", "c"].map((x) => ({ changeId: `m-${x}`, mode: "pool", priority: 0 }));
  const cards = new Map([
    ["m-a", [impCard("bl-m-a--1.1", ["a1.js"], ["a"], { harness: "claude" })]],
    ["m-c", [impCard("bl-m-c--1.1", ["c1.js"], ["a"], { harness: "doubao" })]],
  ]);
  const on = planDispatchBatches({ launches, cardsByChange: cards, enabled: true });
  assert.deepEqual(on.batches, []);
  assert.deepEqual(on.launches.map(proj), launches.map(proj));
});

test("混段 change 只取 implement 卡入批（真实台账形状），纯判卡 change 留 standalone", () => {
  // 真实台账：combined plan 让每个在途 change 的 live 卡都是 implement+review/
  // verify 混段（3.1 verify 实测：上版整段排除混段 change → 候选恒空、批永不成立）。
  const launches = [
    { changeId: "mx-1", mode: "pool", priority: 0 },
    { changeId: "mx-2", mode: "pool", priority: 0 },
    { changeId: "rv-1", mode: "pool", priority: 0 },
  ];
  const cards = new Map([
    ["mx-1", [impCard("bl-mx-1--1.1", ["x1.js"], ["a"]), { taskId: "bl-mx-1--2.1", kind: "review", files: ["shared-r.js"], acceptance: ["a"], harness: null, needs: [] }]],
    ["mx-2", [impCard("bl-mx-2--1.1", ["x2.js"], ["a"]), { taskId: "bl-mx-2--2.1", kind: "verify", files: ["shared-r.js"], acceptance: ["a"], harness: null, needs: [] }]],
    ["rv-1", [{ taskId: "bl-rv-1--2.1", kind: "review", files: ["rv.js"], acceptance: ["a"], harness: null, needs: [] }]],
  ]);
  const on = planDispatchBatches({ launches, cardsByChange: cards, enabled: true });
  // mx-1/mx-2 的 implement 卡聚成 1 批；shared-r.js 是判卡文件，不入批白名单 → 不误判冲突
  assert.equal(on.batches.length, 1);
  assert.deepEqual(on.batches[0].changes, ["mx-1", "mx-2"]);
  assert.deepEqual([...new Set(on.batches[0].cards.flatMap((c) => c.files))].sort(), ["x1.js", "x2.js"]);
  assert.equal(batchChangesArg(on.batches[0]), "mx-1,mx-2");
  // 只有 review 卡的 rv-1 不参与批，原样 standalone（可派性不变）
  assert.ok(on.launches.some((p) => p.changeId === "rv-1" && p.mode === "pool" && p.priority === 0));
});

test("无卡数据的 pool launch 不参与批（standalone，可派性不变）", () => {
  const launches = [{ changeId: "no-card", mode: "pool", priority: 2 }];
  const on = planDispatchBatches({ launches, cardsByChange: new Map(), enabled: true });
  assert.deepEqual(on.batches, []);
  assert.deepEqual(on.launches.map(proj), [{ changeId: "no-card", mode: "pool", priority: 2 }]);
});

// ── 真实派发循环的接线钉（1.2 卡面「每批一次 lane 调用」）────────────────────
// plan 层的 batches[] 只是计划；判事的是 drive 派发循环真正 spawn 的 lane。
// batchLaneArgs 是该循环对每批的唯一 argv 构造点，这里钉住 argv 形状，
// 再钉住循环内恰一次 spawnLane（每批一次 lane，不逐卡拆回）。
test("批 lane argv：--changes 带全批 ∧ --harness 取批级（轮级不覆盖）", () => {
  const on = planDispatchBatches({ launches: FIXTURE, cardsByChange: CARDS, enabled: true });
  const args = batchLaneArgs(on.batches[0], { harness: "round-harness", wt: "/tmp/wt-x", slug: "s", fleetTag: "abc12" });
  assert.equal(args[0], "scripts/tide-run-backlog.mjs");
  assert.equal(args[args.indexOf("--changes") + 1], "ch-a,ch-b,ch-d"); // 小 change 批（含 rework）；大卡 ch-c 单走
  assert.equal(args[args.indexOf("--harness") + 1], "doubao-cdp"); // 批级 harness（batchHarnessOf，缺省=阶梯主力 doubao-cdp）
  assert.equal(args[args.indexOf("--fleet") + 1], "drive-batch-rework-s-abc12");
  assert.equal(args[args.indexOf("--repo") + 1], "/tmp/wt-x");
  assert.equal(args[args.indexOf("--cwd") + 1], "/tmp/wt-x");
  assert.ok(args.includes("--allow-in-flight"));
});

test("派发循环：batches 循环内恰一次 spawnLane（每批一次 lane 调用）", async () => {
  const src = (await import("node:fs")).readFileSync(new URL("../scripts/tide-drive.mjs", import.meta.url), "utf8");
  const start = src.lastIndexOf("for (const b of batches) {"); // 派发循环（planDispatchBatches 内也有同形 for）
  assert.ok(start > 0, "批派发循环在");
  const body = src.slice(start, src.indexOf("return 0;", start));
  assert.equal((body.match(/spawnLane\(/g) ?? []).length, 1, "每批恰一次 lane 调用");
  assert.match(body, /batchLaneArgs\(b, \{/, "argv 走唯一构造点");
});

test("领域亲和：ci-tiering 与 mattermost 不并批，ci-tiering 与 ci-reader 并批（2026-12-17 用户「rework 的领域合并很重要」）", () => {
  const launches = [
    { changeId: "ci-a", mode: "rework", priority: 0, redo: ["bl-ci-a--1.1"] },
    { changeId: "ci-b", mode: "rework", priority: 0, redo: ["bl-ci-b--1.1"] },
    { changeId: "mm-c", mode: "rework", priority: 0, redo: ["bl-mm-c--1.1"] },
  ];
  const cards = new Map([
    ["ci-a", [impCard("bl-ci-a--1.1", ["lib/ci-tiering.mjs"], ["a"])]],
    ["ci-b", [impCard("bl-ci-b--1.1", ["scripts/tide-ci-reader.mjs"], ["a"])]],
    ["mm-c", [impCard("bl-mm-c--1.1", ["lib/mattermost-notify.js"], ["a"])]],
  ]);
  // 缺省 domain-first（用户两轴裁决）：领域同族优先，找不到再退回同仓兜底。
  const on = planDispatchBatches({ launches, cardsByChange: cards, enabled: true });
  const ciBatch = on.batches.find((b) => b.changes.includes("ci-a"));
  assert.ok(ciBatch, "ci-a 应在批里");
  assert.ok(ciBatch.changes.includes("ci-b"), "同 tide-ci 族必须同批（业务视角优先）");
  // mm-c 与 ci 不同族，但同仓兜底允许并——只要批的 axis 标成 project 而不是 domain。
  if (ciBatch.changes.includes("mm-c")) {
    assert.equal(ciBatch.axis, "project", "跨族并批必须标 axis=project（系统兜底，不是业务同族）");
  }
  // domain-only 策略下：跨族绝不并。
  const strict = planDispatchBatches({ launches, cardsByChange: cards, enabled: true, affinityPolicy: "domain-only" });
  const ciStrict = strict.batches.find((b) => b.changes.includes("ci-a"));
  assert.deepEqual([...ciStrict.changes].sort(), ["ci-a", "ci-b"], "domain-only：wire 族不得混进 tide-ci 批");
  assert.ok(strict.launches.some((p) => p.changeId === "mm-c"), "domain-only：mm-c 应 standalone");
});
