// tide-legacy-card-supersede 1.1：判据纯函数 + inspect heal 计划 + drive 过滤
// 判据共用 planLegacySupersede（inspect heal 与 drive inventory 同一来源）。
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const { planLegacySupersede } = await import("./tide-inspect.mjs");
const { planRound, applyLegacySupersedeFilter } = await import("./tide-drive.mjs");
const { makeNeedsSatisfied } = await import("./tide-run-backlog.mjs");
const ledger = await import("../lib/wave-ledger.js");

const CID = "edge-entry-multi-live";
const LEGACY = `bl-${CID}`;
const legacy = (status) => ({ taskId: LEGACY, changeId: CID, status });
const split = (id, status) => ({ taskId: `${LEGACY}--${id}`, changeId: CID, status });

test("正例：legacy 整 change 卡与分卡行并存 → superseded，载荷含兄弟分卡 id", () => {
  const out = planLegacySupersede({ rows: [legacy("ready"), split("1.1", "done"), split("2.1", "queued")] });
  assert.equal(out.length, 1);
  assert.equal(out[0].taskId, LEGACY);
  assert.equal(out[0].changeId, CID);
  assert.deepEqual(out[0].siblings, [`${LEGACY}--1.1`, `${LEGACY}--2.1`]);
});

test("正例（spec 场景4）：分卡行全部 done，legacy 卡仍 ready → 同样退役", () => {
  const out = planLegacySupersede({ rows: [legacy("ready"), split("1.1", "done"), split("2.1", "done")] });
  assert.equal(out.length, 1);
  assert.deepEqual(out[0].siblings, [`${LEGACY}--1.1`, `${LEGACY}--2.1`]);
});

test("负例：无分卡行的整 change 卡不动（判据取兄弟行而非 plan 文件）", () => {
  assert.deepEqual(planLegacySupersede({ rows: [legacy("ready")] }), []);
});

test("负例：legacy 卡已是终态 done → 不动（done 是历史，cancel 伪造审计）", () => {
  assert.deepEqual(planLegacySupersede({ rows: [legacy("done"), split("1.1", "done")] }), []);
});

test("负例：--merge 占位不是分卡证据（旧整 change 流程自己的卡）", () => {
  const rows = [legacy("ready"), { taskId: `${LEGACY}--merge`, changeId: CID, status: "ready" }];
  assert.deepEqual(planLegacySupersede({ rows }), []);
});

test("drive 正例：legacy 卡被过滤出活卡集，planRound 不再拉起（lane 不为它启动）", () => {
  const c = { changeId: CID, cards: [legacy("ready")], implementIds: [LEGACY] };
  const superseded = applyLegacySupersedeFilter(c, [LEGACY, `${LEGACY}--1.1`, `${LEGACY}--2.1`]);
  assert.equal(superseded.length, 1);
  assert.equal(c.cards.length, 0);
  assert.deepEqual(c.implementIds, []);
  const { launch, skip } = planRound({ changes: [c] });
  assert.deepEqual(launch, []);
  assert.ok(skip.some((s) => s.changeId === CID));
});

test("drive 正例（全部兄弟 done）：台账读到的 done 分卡仍触发过滤", () => {
  const c = { changeId: CID, cards: [legacy("ready")], implementIds: [LEGACY] };
  const superseded = applyLegacySupersedeFilter(c, [LEGACY, `${LEGACY}--1.1`]);
  assert.equal(superseded.length, 1);
  assert.equal(c.cards.length, 0);
});

test("drive 负例：无分卡行，整 change 卡仍入活卡集，planRound 照常拉起 pool", () => {
  const c = { changeId: CID, cards: [legacy("ready")], implementIds: [LEGACY] };
  const superseded = applyLegacySupersedeFilter(c, [LEGACY]);
  assert.deepEqual(superseded, []);
  assert.equal(c.cards.length, 1);
  const { launch } = planRound({ changes: [c] });
  assert.ok(launch.some((p) => p.changeId === CID && p.mode === "pool"));
});

// needs 放行对真台账复跑：supersede 的 cancelled 放行，操作员 cancel 不放行。
const latestGateOf = () => null;
const tmpDb = mkdtempSync(path.join(tmpdir(), "tide-legacy-supersede-"));
ledger.configureWaveLedgerDb(path.join(tmpDb, "tide.db"));
const needsSatisfied = makeNeedsSatisfied({ getTask: ledger.getTask, listTaskEvents: ledger.listTaskEvents, latestGateEvent: latestGateOf });

function card(waveId, taskId, needs = []) {
  ledger.createTask({
    taskId, waveId, changeId: CID, repo: "/tmp/repo",
    baseSha: "deadbeef", branch: "tide/x", acceptance: [{ id: "a", text: "done" }], needs,
  });
}

test("needs 正例：supersede 的 cancelled 前置放行，下游 queued 卡可 offer", async () => {
  const waveId = ledger.createWave({ capacity: 2 }).waveId;
  card(waveId, "legacy-ok");
  card(waveId, "down-ok", ["legacy-ok"]);
  ledger.recordTaskEvent("legacy-ok", "task.legacy_card_superseded", { detail: { siblings: ["bl-x--1.1"] } });
  await ledger.cancelTask("legacy-ok");
  assert.equal(needsSatisfied("legacy-ok", "cancelled"), true);
  const r = ledger.offerTask("down-ok", { needsSatisfied });
  assert.equal(r.ok, true, JSON.stringify(r));
});

test("needs 负例：操作员 cancel（无 supersede 事件）不放行，下游保持 queued", async () => {
  const waveId = ledger.createWave({ capacity: 2 }).waveId;
  card(waveId, "legacy-plain");
  card(waveId, "down-stuck", ["legacy-plain"]);
  await ledger.cancelTask("legacy-plain");
  assert.equal(needsSatisfied("legacy-plain", "cancelled"), false);
  const r = ledger.offerTask("down-stuck", { needsSatisfied });
  assert.equal(r.ok, false);
  assert.equal(r.code, "needs_pending");
  assert.equal(ledger.getTask("down-stuck").status, "queued");
});

test.after(() => rmSync(tmpDb, { recursive: true, force: true }));

// ── 第二形态（2026-12-14）：plan change 上的 --review/--verify 幽灵占位卡 ──
test("plan change 的 review/verify 占位卡随分卡一起退役；legacy 流程自己的占位卡不算分卡证据", () => {
  const rows = [
    { taskId: "bl-x--1.1", changeId: "x", status: "done" },
    { taskId: "bl-x--2.1", changeId: "x", status: "done" },
    { taskId: "bl-x--review", changeId: "x", status: "queued" },
    { taskId: "bl-x--verify", changeId: "x", status: "queued" },
  ];
  const out = planLegacySupersede({ rows, planChanges: new Set(["x"]) });
  const ids = out.map((o) => o.taskId).sort();
  assert.deepEqual(ids, ["bl-x--review", "bl-x--verify"]);
});
test("防止误伤：无 plan 的 legacy change（分卡只有自己的 review/verify 占位）不退役任何东西", () => {
  const rows = [
    { taskId: "bl-y", changeId: "y", status: "running" },
    { taskId: "bl-y--review", changeId: "y", status: "queued" },
    { taskId: "bl-y--verify", changeId: "y", status: "queued" },
  ];
  const out = planLegacySupersede({ rows, planChanges: new Set() });
  assert.equal(out.length, 0, JSON.stringify(out));
});
