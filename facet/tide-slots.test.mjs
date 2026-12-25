// 固定工位数据源：席位/认领/进程树（harness·模型·任务·阶段·验收）/蓝图进度/ETA/空闲原因。
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  readSlotsSnapshot,
  parseSlotLog,
  parsePsTable,
  describeSlotProcess,
  parseChatPrompt,
  parseLedgerStats,
  parseLiveSessions,
  parseBudgetRefusals,
  buildBlueprintProgress,
  normalizeArchiveSlug,
  loadArchivedChanges,
  loadBlueprintIndex,
  siblingRepoArchiveDirsOf,
} from "./tide-slots.js";

const NOW = 1_800_000_000_000;
const EMPTY_BLUEPRINTS = { changeToStories: new Map(), blueprints: new Map() };

function fixture() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "slots-test-"));
  const claims = path.join(dir, "pull-claims");
  mkdirSync(claims);
  writeFileSync(path.join(claims, encodeURIComponent("rework|alpha-change")), JSON.stringify({ slot: "slot-p1-3", at: NOW - 30_000, pid: 111 }));
  writeFileSync(path.join(claims, encodeURIComponent("pool|beta-change")), JSON.stringify({ slot: "slot-p1-4", at: NOW - 700_000, pid: 222 }));
  writeFileSync(path.join(claims, encodeURIComponent("pool|gamma-change")), JSON.stringify({ slot: "slot-p1-5", at: NOW - 10_000, pid: 333 }));
  writeFileSync(path.join(dir, "pull-plan.json"), JSON.stringify({ updatedAt: NOW - 5_000, entries: [{ changeId: "alpha-change", mode: "rework", priority: 5 }, { changeId: "delta-change", mode: "pool", priority: 0 }] }));
  return dir;
}

test("parseSlotLog: claimed/done/other events and per-slot aggregates", () => {
  const log = [
    "[slot slot-p1-3] 领到 rework|alpha-change（priority=5）",
    "[slot slot-p1-3] rework|alpha-change 跑完 110s — 回来领下一条",
    "[other line] ignored",
    "[slot slot-p1-4] 领到 pool|beta-change（priority=0）",
    "[slot slot-p1-4] still running (50s) — pending: x",
  ].join("\n");
  const { perSlot, recentEvents } = parseSlotLog(log);
  assert.equal(perSlot.get("slot-p1-3").completions, 1);
  assert.equal(perSlot.get("slot-p1-3").totalSecs, 110);
  assert.equal(perSlot.get("slot-p1-3").lastPriority, 5);
  assert.equal(perSlot.get("slot-p1-4").events.at(-1).type, "log");
  assert.equal(recentEvents.length, 4);
  assert.equal(recentEvents[0].slot, "slot-p1-4");
});

test("parsePsTable + descendantsOf: process tree rows", () => {
  const rows = parsePsTable("  500     1 node worker.mjs\n  501   500 node tide-run-backlog.mjs --changes x\n  502   501 node facet chat --harness doubao\n");
  assert.equal(rows.length, 3);
  assert.equal(rows[1].ppid, 500);
  const d = describeSlotProcess(500, rows);
  assert.equal(d.taskId, null);
  assert.equal(d.harness, "doubao");
  assert.equal(d.phase, "running");
});

test("parseChatPrompt + describeSlotProcess: harness/model/task/stage/acceptance/whitelist", () => {
  const prompt = [
    "任务: bl-alpha--1.2",
    "波次: backlog-123-abc",
    "仓库: /work/wt",
    "分支: drive/alpha",
    "",
    "THIS CARD is plan task `1.2` (kind=implement)",
    "只允许改这些文件:",
    "- src/a.js",
    "- src/a.test.mjs",
    "验收判据:",
    "1. node --test src/a.test.mjs",
    "2. echo ok",
    "交付纪律 [advisory]: 不要提交",
  ].join("\\012");
  const parsed = parseChatPrompt(prompt);
  assert.equal(parsed.taskId, "bl-alpha--1.2");
  assert.equal(parsed.wave, "backlog-123-abc");
  assert.equal(parsed.branch, "drive/alpha");
  assert.equal(parsed.stage, "implement");
  assert.deepEqual(parsed.acceptance, ["node --test src/a.test.mjs", "echo ok"]);
  assert.deepEqual(parsed.whitelist, ["src/a.js", "src/a.test.mjs"]);

  const args = [
    " 502 501 node /opt/homebrew/bin/facet chat --harness doubao --json --work /work/wt --model \"DeepSeek V4.1 Flash\" --pack k-1 --agent tide-implementer --prompt " + prompt,
  ];
  const rows = parsePsTable(
    [
      " 500 1 node /y/scripts/tide-slot-worker.mjs",
      " 501 500 node /y/scripts/tide-run-backlog.mjs --changes alpha --force-redo bl-alpha--1.2 --harness doubao-cdp --fleet pull-rework-alpha --repo /work/wt --cwd /work/wt --allow-in-flight",
      ...args,
      " 503 502 node /bin/doubao acp serve -y -C /work/wt --model DeepSeek V4.1 Flash --effort max",
    ].join("\n"),
  );
  const info = describeSlotProcess(500, rows);
  assert.equal(info.harness, "doubao-cdp");
  assert.equal(info.harnessCli, "doubao-acp");
  assert.equal(info.model, "DeepSeek V4.1 Flash");
  assert.equal(info.agent, "tide-implementer");
  assert.equal(info.taskId, "bl-alpha--1.2");
  assert.equal(info.stage, "implement");
  assert.equal(info.stageLabel, "实施");
  assert.equal(info.worktree, "/work/wt");
  assert.equal(info.repo, "/work/wt");
  assert.equal(info.fleet, "pull-rework-alpha");
  assert.equal(info.taskPid, 502);
  assert.deepEqual(info.acceptance, ["node --test src/a.test.mjs", "echo ok"]);
  assert.deepEqual(info.whitelist, ["src/a.js", "src/a.test.mjs"]);
  assert.equal(info.phase, "running");

  const reviewer = parseChatPrompt("任务: bl-beta--review-verify\\012REVIEW + VERIFY OpenSpec change `beta`");
  assert.equal(reviewer.stage, "review-verify");
});

test("parseLedgerStats + buildBlueprintProgress: done/total, 12h rate, ETA, zero-card blueprints", () => {
  const stats = parseLedgerStats(
    ["alpha\tdone\t5\t2", "alpha\trunning\t1\t0", "alpha\tqueued\t2\t0", "alpha\tblocked\t0\t0", "alpha\tcancelled\t3\t0", "beta\tdone\t1\t0", "beta\tqueued\t1\t0"].join("\n").replace(/ /g, ""),
  );
  assert.equal(stats.get("alpha").total, 8);
  assert.equal(stats.get("alpha").done, 5);
  assert.equal(stats.get("alpha").running, 1);
  assert.equal(stats.get("alpha").queued, 2);
  assert.equal(stats.get("alpha").cancelled, 3);
  assert.equal(stats.get("alpha").done12h, 2);
  assert.equal(stats.get("alpha").completed, false);
  assert.equal(stats.get("beta").completed, false);

  const index = {
    changeToStories: new Map(),
    blueprints: new Map([
      ["bp-a", { name: "bp-a", file: "product-blueprints/bp-a.yaml", storyCount: 3, changes: new Set(["alpha"]) }],
      ["bp-b", { name: "bp-b", file: "product-blueprints/bp-b.yaml", storyCount: 1, changes: new Set(["beta"]) }],
      ["bp-zero", { name: "bp-zero", file: "product-blueprints/bp-zero.yaml", storyCount: 2, changes: new Set() }],
    ]),
  };
  const list = buildBlueprintProgress({ index, ledgerStats: stats, activeSlotsByBlueprint: new Map([["bp-a", 2]]), now: NOW });
  const a = list.find((b) => b.name === "bp-a");
  const b = list.find((x) => x.name === "bp-b");
  assert.equal(a.done, 5);
  assert.equal(a.total, 8);
  assert.equal(a.remaining, 3);
  assert.equal(a.activeSlots, 2);
  assert.equal(a.actionable, 3);
  assert.equal(a.changesDone, 0);
  assert.equal(a.ratePerHour, 0.17);
  assert.ok(Math.abs(a.etaHours - 3 / (2 / 12)) < 0.01);
  assert.match(a.etaText, /^≈18\.0 小时（可推进 3 卡，近12h完成 2 卡）/);
  assert.equal(b.etaText, "近12h 0 卡完成，无法估时（可推进 1 卡）");
  const zero = list.find((x) => x.name === "bp-zero");
  assert.equal(zero.total, 0);
  assert.equal(zero.etaText, "未拆 change");
  assert.equal(list[0].name, "bp-a"); // active slots sort first
});

test("readSlotsSnapshot: 固定 18 席位不重排；状态 preparing/stale/dead/idle；claimed 不冒充 working", () => {
  const dir = fixture();
  try {
    const log = [
      "[slot slot-p1-3] 领到 rework|alpha-change（priority=5）",
      "[slot slot-p1-3] rework|alpha-change 跑完 110s — 回来领下一条",
      "[slot slot-p1-3] 领到 rework|alpha-change（priority=5）",
      "[slot slot-p1-4] 领到 pool|beta-change（priority=0）",
    ].join("\n");
    const snap = readSlotsSnapshot({
      dispatchDir: dir,
      target: 18,
      now: NOW,
      aliveFn: (pid) => pid === 111 || pid === 222,
      readTail: () => log,
      workers: [
        { pid: 111, slot: "slot-p1-3" },
        { pid: 222, slot: "slot-p1-4" },
      ],
      psRows: [],
      blueprintIndex: EMPTY_BLUEPRINTS,
      ledgerQuery: () => "",
    });
    assert.equal(snap.ok, true);
    assert.equal(snap.workers, 2);
    assert.equal(snap.claims, 3);
    assert.equal(snap.queue, 2);
    assert.equal(snap.claimable, 1); // delta-change 可领；alpha 已被领
    assert.equal(snap.slots.length, 18);
    assert.deepEqual(snap.slots.map((s) => s.seat), Array.from({ length: 18 }, (_, i) => i + 1));
    assert.equal(snap.slots[2].slot, "slot-p1-3");
    assert.equal(snap.slots[2].status, "preparing"); // 只有 claim、没有 facet chat / live 会话
    assert.equal(snap.working, 0);
    assert.equal(snap.preparing, 1);
    assert.equal(snap.stale, 1);
    assert.equal(snap.dead, 1);
    assert.equal(snap.occupied, 2); // preparing + stale，dead 不算占用
    const active = snap.slots.filter((s) => s.status !== "idle");
    assert.equal(active.length, 3);
    const by = Object.fromEntries(active.map((s) => [s.slot, s]));
    assert.equal(by["slot-p1-3"].mode, "rework");
    assert.equal(by["slot-p1-3"].change, "alpha-change");
    assert.equal(by["slot-p1-3"].priority, 5);
    assert.equal(by["slot-p1-3"].completions, 1);
    assert.equal(by["slot-p1-3"].avgSecs, 110);
    assert.equal(by["slot-p1-3"].ageMs, 30_000);
    assert.equal(by["slot-p1-4"].status, "stale"); // alive but age > TTL 10min
    assert.equal(by["slot-p1-5"].status, "dead"); // pid not alive and no worker
    assert.equal(snap.slots.filter((s) => s.status === "idle").length, 15);
    assert.match(snap.idleNote, /可领的活只有 1 个 change/);
    assert.equal(snap.planPreview.find((e) => e.changeId === "alpha-change").status, "claimed");
    assert.equal(snap.planPreview.find((e) => e.changeId === "delta-change").status, "claimable");
    const idle = snap.slots[0];
    assert.equal(idle.seat, 1);
    assert.equal(idle.slot, "slot-p1-1");
    assert.ok(idle.idleReason);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("readSlotsSnapshot: 席位挂 harness/任务/阶段/蓝图/验证入口，蓝图带 ETA", () => {
  const dir = fixture();
  try {
    const prompt = ["任务: bl-alpha--1.2", "波次: w-1", "分支: drive/alpha", "THIS CARD (kind=implement)", "只允许改这些文件:", "- src/a.js", "验收判据:", "1. node --test src/a.test.mjs", "交付纪律: x"].join("\\012");
    const psRows = parsePsTable(
      [
        " 501 111 node /y/tide-run-backlog.mjs --changes alpha-change --harness doubao-cdp --fleet pull-rework-alpha --repo /work/wt --cwd /work/wt",
        " 502 501 node /opt/homebrew/bin/facet chat --harness doubao --work /work/wt --model DeepSeek V4.1 Flash --agent tide-implementer --prompt " + prompt,
        " 503 502 /bin/doubao acp serve -y -C /work/wt",
      ].join("\n"),
    );
    const index = {
      changeToStories: new Map([["alpha-change", [{ blueprint: "tide", file: "product-blueprints/tide.yaml", storyId: "us-a", storyTitle: "故事A" }]]]),
      blueprints: new Map([["tide", { name: "tide", file: "product-blueprints/tide.yaml", storyCount: 3, changes: new Set(["alpha-change"]) }]]),
    };
    const snap = readSlotsSnapshot({
      dispatchDir: dir, target: 4, now: NOW, aliveFn: () => true, readTail: () => "",
      workers: [{ pid: 111, slot: "slot-p1-3" }, { pid: 222, slot: "slot-p1-4" }, { pid: 333, slot: "slot-p1-5" }],
      psRows, blueprintIndex: index,
      ledgerQuery: (sql) => (sql.includes("task_ledger") ? "alpha-change\tdone\t3\t1\nalpha-change\trunning\t1\t0\n" : ""),
    });
    const slot = snap.slots.find((s) => s.slot === "slot-p1-3");
    assert.equal(slot.harness, "doubao-cdp");
    assert.equal(slot.harnessCli, "doubao-acp");
    assert.equal(slot.model, "DeepSeek V4.1 Flash");
    assert.equal(slot.agent, "tide-implementer");
    assert.equal(slot.taskId, "bl-alpha--1.2");
    assert.equal(slot.stageLabel, "实施");
    assert.equal(slot.blueprint.name, "tide");
    assert.equal(slot.blueprint.storyId, "us-a");
    assert.equal(slot.blueprint.progress, "3/4 卡");
    assert.match(slot.blueprint.etaText, /≈12\.0 小时/);
    assert.equal(slot.verify.taskCmd, "tide show bl-alpha--1.2 --json");
    assert.equal(slot.verify.openspecDir, "openspec/changes/alpha-change/");
    assert.deepEqual(slot.verify.acceptance, ["node --test src/a.test.mjs"]);
    assert.equal(snap.blueprints.length, 1);
    assert.equal(snap.blueprints[0].name, "tide");
    assert.equal(snap.blueprints[0].activeSlots, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("readSlotsSnapshot: missing dispatch dir / log degrades to all-idle without throwing", () => {
  const snap = readSlotsSnapshot({
    dispatchDir: "/nonexistent-slots-dir", target: 4, now: NOW, readTail: () => "",
    workers: [], psRows: [], blueprintIndex: EMPTY_BLUEPRINTS, ledgerQuery: () => "",
  });
  assert.equal(snap.ok, true);
  assert.equal(snap.claims, 0);
  assert.equal(snap.workers, 0);
  assert.equal(snap.slots.length, 4);
  assert.ok(snap.slots.every((s) => s.status === "idle"));
  assert.equal(snap.idleNote, "计划为空：drive 还没发布下一拍");
});
test("readSlotsSnapshot: claim 文件过期/缺失但 worker 子进程仍在跑 lane → 按进程树补齐为 working", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "slots-infer-"));
  try {
    writeFileSync(path.join(dir, "pull-plan.json"), JSON.stringify({
      updatedAt: NOW - 5_000,
      entries: [{ changeId: "alpha-change", mode: "rework", priority: 5 }, { changeId: "delta-change", mode: "pool", priority: 0 }],
    }));
    const psRows = parsePsTable([
      " 111 1 node /y/scripts/tide-slot-worker.mjs",
      " 501 111 node /y/scripts/tide-run-backlog.mjs --changes alpha-change --harness doubao-cdp --fleet pull-rework-alpha-change-abc --repo /w --cwd /w --allow-in-flight",
      " 502 501 node /opt/homebrew/bin/facet chat --harness doubao --work /w --prompt 任务: bl-alpha--1.2",
    ].join("\n"));
    const snap = readSlotsSnapshot({
      dispatchDir: dir, target: 4, now: NOW, aliveFn: () => true, readTail: () => "",
      workers: [{ pid: 111, slot: "slot-p1-3" }], psRows, blueprintIndex: EMPTY_BLUEPRINTS, ledgerQuery: () => "",
    });
    const slot = snap.slots.find((s) => s.slot === "slot-p1-3");
    assert.equal(slot.status, "working");
    assert.equal(slot.change, "alpha-change");
    assert.equal(slot.mode, "rework");
    assert.equal(slot.key, "rework|alpha-change");
    assert.equal(slot.workerPid, 111);
    assert.equal(slot.claimMissing, true);
    assert.equal(slot.phase, "running");
    assert.equal(snap.working, 1);
    assert.equal(snap.occupied, 1);
    assert.equal(snap.claims, 1); // 有效占席（含进程树兜底）
    assert.equal(snap.claimFiles, 0);
    assert.equal(snap.planPreview.find((e) => e.changeId === "alpha-change").status, "claimed");
    assert.equal(snap.planPreview.find((e) => e.changeId === "delta-change").status, "claimable");
    assert.match(snap.idleNote, /空闲席位 3 个/);
    assert.equal(snap.slots.find((s) => s.seat === 1).status, "idle");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("readSlotsSnapshot: claim 心跳过期但 worker 有存活 lane（无 facet chat）→ preparing，不算 working", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "slots-stale-lane-"));
  try {
    const claims = path.join(dir, "pull-claims");
    mkdirSync(claims);
    writeFileSync(path.join(claims, encodeURIComponent("rework|alpha-change")), JSON.stringify({ slot: "slot-p1-3", at: NOW - 700_000, pid: 111 }));
    writeFileSync(path.join(dir, "pull-plan.json"), JSON.stringify({ updatedAt: NOW - 5_000, entries: [{ changeId: "alpha-change", mode: "rework", priority: 5 }] }));
    const psRows = parsePsTable([
      " 111 1 node /y/scripts/tide-slot-worker.mjs",
      " 501 111 node /y/scripts/tide-run-backlog.mjs --changes alpha-change --fleet pull-rework-alpha-change-abc --repo /w --cwd /w",
    ].join("\n"));
    const snap = readSlotsSnapshot({
      dispatchDir: dir, target: 4, now: NOW, aliveFn: () => true, readTail: () => "",
      workers: [{ pid: 111, slot: "slot-p1-3" }], psRows, blueprintIndex: EMPTY_BLUEPRINTS, ledgerQuery: () => "",
    });
    const slot = snap.slots.find((s) => s.slot === "slot-p1-3");
    assert.equal(slot.status, "preparing");
    assert.equal(slot.stale, true);
    assert.equal(slot.claimMissing, false);
    assert.equal(snap.working, 0);
    assert.equal(snap.preparing, 1);
    assert.equal(snap.occupied, 1);
    assert.equal(snap.stale, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("normalizeArchiveSlug + loadArchivedChanges: 去掉日期前缀，目录缺失降级为空集", () => {
  assert.equal(normalizeArchiveSlug("2026-09-24-add-vertical-sample-packs"), "add-vertical-sample-packs");
  assert.equal(normalizeArchiveSlug("plain-change"), "plain-change");
  const dir = mkdtempSync(path.join(os.tmpdir(), "archive-test-"));
  try {
    mkdirSync(path.join(dir, "2026-09-24-add-vertical-sample-packs"), { recursive: true });
    mkdirSync(path.join(dir, "2026-12-18-serious-text-story-evidence"), { recursive: true });
    writeFileSync(path.join(dir, ".DS_Store"), "x");
    const set = loadArchivedChanges({ dir, now: NOW });
    assert.equal(set.has("add-vertical-sample-packs"), true);
    assert.equal(set.has("serious-text-story-evidence"), true);
    assert.equal(set.has(".DS_Store"), false);
    const missing = loadArchivedChanges({ dir: "/nonexistent-archive-dir-xyz", now: NOW });
    assert.equal(missing.size, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("buildBlueprintProgress: 归档 change 计完成；归档残留卡不计可推进；未建卡单列", () => {
  const stats = parseLedgerStats([
    "card-done\tdone\t2\t1",
    "card-progress\tdone\t1\t0",
    "card-progress\tqueued\t2\t0",
    "arch-residual\tdone\t3\t1",
    "arch-residual\tqueued\t1\t0",
  ].join("\n"));
  const index = {
    changeToStories: new Map(),
    blueprints: new Map([
      ["bp-a", { name: "bp-a", file: "product-blueprints/bp-a.yaml", storyCount: 2, changes: new Set(["arch-old", "card-done", "card-progress", "unbuilt"]) }],
      ["bp-b", { name: "bp-b", file: "product-blueprints/bp-b.yaml", storyCount: 1, changes: new Set(["arch-residual"]) }],
      ["bp-c", { name: "bp-c", file: "product-blueprints/bp-c.yaml", storyCount: 1, changes: new Set(["arch-old"]) }],
    ]),
  };
  const archived = new Set(["arch-old", "card-done", "arch-residual"]);
  const list = buildBlueprintProgress({ index, ledgerStats: stats, archivedChanges: archived, now: NOW });
  const a = list.find((x) => x.name === "bp-a");
  assert.equal(a.changes, 4);
  assert.equal(a.changesWithCards, 2);
  assert.equal(a.changesArchived, 2); // arch-old + card-done
  assert.equal(a.changesDone, 2); // arch-old 归档 + card-done 归档
  assert.equal(a.changesUncarded, 1); // unbuilt
  assert.equal(a.total, 5); // card-done 2 + card-progress 3
  assert.equal(a.done, 3);
  assert.equal(a.remaining, 2);
  assert.equal(a.queued, 2);
  assert.equal(a.actionable, 2);
  assert.match(a.etaText, /1 change 未建卡未计入/);

  const b = list.find((x) => x.name === "bp-b");
  assert.equal(b.changesDone, 1);
  assert.equal(b.total, 3); // archived → residual queued 1 不计入 total
  assert.equal(b.done, 3);
  assert.equal(b.queued, 0);
  assert.equal(b.remaining, 0);
  assert.equal(b.etaText, "全部完成（1/1 change 已完成）");

  const c = list.find((x) => x.name === "bp-c");
  assert.equal(c.total, 0);
  assert.equal(c.changesDone, 1);
  assert.equal(c.etaText, "全部 change 已完成（1/1）");
});

test("readSlotsSnapshot: 在跑席位归属全部蓝图 + 未归属单列，加总可与总在跑对账", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "slots-bpactive-"));
  try {
    const claims = path.join(dir, "pull-claims");
    mkdirSync(claims);
    writeFileSync(path.join(claims, encodeURIComponent("rework|alpha")), JSON.stringify({ slot: "slot-p1-1", at: NOW - 1000, pid: 111 }));
    writeFileSync(path.join(claims, encodeURIComponent("rework|beta")), JSON.stringify({ slot: "slot-p1-2", at: NOW - 1000, pid: 222 }));
    writeFileSync(path.join(dir, "pull-plan.json"), JSON.stringify({ updatedAt: NOW - 1000, entries: [] }));
    const index = {
      changeToStories: new Map([
        ["alpha", [
          { blueprint: "bp-a", file: "product-blueprints/bp-a.yaml", storyId: "us-a", storyTitle: "A" },
          { blueprint: "bp-b", file: "product-blueprints/bp-b.yaml", storyId: "us-b", storyTitle: "B" },
        ]],
      ]),
      blueprints: new Map([
        ["bp-a", { name: "bp-a", file: "product-blueprints/bp-a.yaml", storyCount: 1, changes: new Set(["alpha", "old-archived"]) }],
        ["bp-b", { name: "bp-b", file: "product-blueprints/bp-b.yaml", storyCount: 1, changes: new Set(["alpha"]) }],
      ]),
    };
    const psRows = parsePsTable([
      " 111 1 node /y/scripts/tide-slot-worker.mjs",
      " 121 111 node /y/scripts/tide-run-backlog.mjs --changes alpha --harness doubao-acp --repo /w1 --cwd /w1",
      " 122 121 node /opt/homebrew/bin/facet chat --harness doubao --work /w1 --prompt 任务: bl-alpha--1.1",
      " 211 1 node /y/scripts/tide-slot-worker.mjs",
      " 221 211 node /y/scripts/tide-run-backlog.mjs --changes beta --harness doubao-acp --repo /w2 --cwd /w2",
      " 222 221 node /opt/homebrew/bin/facet chat --harness doubao --work /w2 --prompt 任务: bl-beta--1.1",
    ].join("\n"));
    const snap = readSlotsSnapshot({
      dispatchDir: dir, target: 2, now: NOW, aliveFn: () => true, readTail: () => "",
      workers: [{ pid: 111, slot: "slot-p1-1" }, { pid: 211, slot: "slot-p1-2" }], psRows,
      blueprintIndex: index, archivedChanges: new Set(["old-archived"]),
      ledgerQuery: () => "",
    });
    assert.equal(snap.working, 2);
    assert.equal(snap.blueprintActive.totalActiveSlots, 2);
    assert.equal(snap.blueprintActive.assignedActiveSlots, 1);
    assert.equal(snap.blueprintActive.unassignedActiveSlots, 1);
    assert.deepEqual(snap.blueprintActive.unassignedChanges, [{ changeId: "beta", slots: 1 }]);
    assert.equal(snap.blueprintActive.sumByBlueprint, 2);
    assert.equal(snap.blueprintActive.sharedActiveSlots, 1); // alpha 同时挂 bp-a / bp-b，多算 1 席
    const a = snap.blueprints.find((b) => b.name === "bp-a");
    const b = snap.blueprints.find((b) => b.name === "bp-b");
    assert.equal(a.activeSlots, 1);
    assert.equal(b.activeSlots, 1);
    assert.equal(a.changesDone, 1); // old-archived 归档完成，alpha 未建卡
    assert.equal(a.changesUncarded, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("跨仓蓝图 change：links.repos/sibling archive 计完成，不再误报未建卡", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "xrepo-bp-"));
  try {
    const bpDir = path.join(dir, "product-blueprints");
    mkdirSync(bpDir, { recursive: true });
    writeFileSync(path.join(bpDir, "yongyi.yaml"), `
schema: product-blueprint/v1
user_stories:
  - id: us-a
    title: A
    links:
      changes: [memory-bitemporal-links, local-change]
    repos: [fd-memory]
  - id: us-b
    title: B
    repos: [fd-memory]
    links:
      changes: [cross-repo-2]
      repos: [fd-memory]
`);
    const index = loadBlueprintIndex({ dir: bpDir, now: NOW });
    assert.deepEqual([...index.changeRepos.get("memory-bitemporal-links")], ["fd-memory"]);
    assert.deepEqual([...index.changeRepos.get("cross-repo-2")], ["fd-memory"]);
    assert.deepEqual([...index.changeRepos.get("local-change")], ["fd-memory"]); // 故事级 repos 对该故事所有 change 可查跨仓归档

    const localArchive = path.join(dir, "local", "openspec", "changes", "archive");
    const siblingArchive = path.join(dir, "fd-memory", "openspec", "changes", "archive");
    mkdirSync(localArchive, { recursive: true });
    mkdirSync(siblingArchive, { recursive: true });
    mkdirSync(path.join(siblingArchive, "2026-12-16-memory-bitemporal-links"), { recursive: true });
    mkdirSync(path.join(siblingArchive, "2026-12-16-cross-repo-2"), { recursive: true });
    const dirs = siblingRepoArchiveDirsOf(index, localArchive);
    assert.deepEqual(dirs, [siblingArchive]);
    const archived = loadArchivedChanges({ dir: localArchive, extraDirs: dirs, now: NOW });
    assert.equal(archived.has("memory-bitemporal-links"), true);
    assert.equal(archived.has("cross-repo-2"), true);

    const stats = parseLedgerStats("local-change\tdone\t1\t0\n");
    const progress = buildBlueprintProgress({ index, ledgerStats: stats, archivedChanges: archived, now: NOW });
    const bp = progress.find((x) => x.name === "yongyi");
    assert.equal(bp.changes, 3);
    assert.equal(bp.changesDone, 3);
    assert.equal(bp.changesArchived, 2);
    assert.equal(bp.changesUncarded, 0);
    assert.equal(bp.etaText, "全部完成（3/3 change 已完成）");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("readSlotsSnapshot: 历史重复席位 worker 不折叠成假空闲，顺延到缺失席位", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "slots-dup-seat-"));
  try {
    const claims = path.join(dir, "pull-claims");
    mkdirSync(claims);
    const putClaim = (key, slot, pid) => writeFileSync(
      path.join(claims, encodeURIComponent(key)),
      JSON.stringify({ slot, at: NOW - 5_000, pid }),
    );
    putClaim("rework|alpha-change", "slot-p1-1", 101);
    putClaim("pool|beta-change", "slot-p2-1", 102); // 席位 1 重复
    putClaim("pool|gamma-change", "slot-p1-3", 103);
    putClaim("pool|delta-change", "slot-p1-4", 104);
    writeFileSync(path.join(dir, "pull-plan.json"), JSON.stringify({
      updatedAt: NOW - 5_000,
      entries: [
        { changeId: "alpha-change", mode: "rework", priority: 5 },
        { changeId: "beta-change", mode: "pool", priority: 0 },
        { changeId: "gamma-change", mode: "pool", priority: 0 },
        { changeId: "delta-change", mode: "pool", priority: 0 },
      ],
    }));
    const psRows = parsePsTable([
      " 101 1 node /y/scripts/tide-slot-worker.mjs",
      " 201 101 node /y/tide-run-backlog.mjs --changes alpha-change --fleet pull-rework-alpha-change --repo /w1 --cwd /w1",
      " 202 201 node /opt/homebrew/bin/facet chat --harness doubao --work /w1 --prompt 任务: bl-alpha-change--1.1",
      " 102 1 node /y/scripts/tide-slot-worker.mjs",
      " 203 102 node /y/tide-run-backlog.mjs --changes beta-change --fleet pull-pool-beta-change --repo /w2 --cwd /w2",
      " 204 203 node /opt/homebrew/bin/facet chat --harness doubao --work /w2 --prompt 任务: bl-beta-change--1.1",
      " 103 1 node /y/scripts/tide-slot-worker.mjs",
      " 205 103 node /y/tide-run-backlog.mjs --changes gamma-change --fleet pull-pool-gamma-change --repo /w3 --cwd /w3",
      " 206 205 node /opt/homebrew/bin/facet chat --harness doubao --work /w3 --prompt 任务: bl-gamma-change--1.1",
      " 104 1 node /y/scripts/tide-slot-worker.mjs",
      " 207 104 node /y/tide-run-backlog.mjs --changes delta-change --fleet pull-pool-delta-change --repo /w4 --cwd /w4",
      " 208 207 node /opt/homebrew/bin/facet chat --harness doubao --work /w4 --prompt 任务: bl-delta-change--1.1",
    ].join("\n"));
    const snap = readSlotsSnapshot({
      dispatchDir: dir,
      target: 4,
      now: NOW,
      aliveFn: () => true,
      readTail: () => "",
      workers: [
        { pid: 101, slot: "slot-p1-1" },
        { pid: 102, slot: "slot-p2-1" },
        { pid: 103, slot: "slot-p1-3" },
        { pid: 104, slot: "slot-p1-4" },
      ],
      psRows,
      blueprintIndex: EMPTY_BLUEPRINTS,
      ledgerQuery: () => "",
    });
    assert.equal(snap.workers, 4);
    assert.equal(snap.working, 4);
    assert.equal(snap.preparing, 0);
    assert.equal(snap.idle, 0);
    assert.equal(snap.claims, 4);
    assert.deepEqual(snap.slots.map((s) => s.seat), [1, 2, 3, 4]);
    assert.equal(snap.slots[0].slot, "slot-p1-1");
    assert.equal(snap.slots[1].slot, "slot-p2-1"); // 重复席位 1 顺延到缺失席位 2
    assert.equal(snap.slots[1].status, "working");
    assert.equal(snap.slots[1].change, "beta-change");
    assert.equal(snap.slots[2].slot, "slot-p1-3");
    assert.equal(snap.slots[3].slot, "slot-p1-4");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("parseLiveSessions/parseBudgetRefusals: PG 行 → 真实会话与预算拒绝", () => {
  const live = parseLiveSessions("codex-acp\tbl-a--1.1\t2\ndoubao-acp\t\t1\ndoubao-cdp\tbl-b\t0\n");
  assert.equal(live.total, 3);
  assert.deepEqual(live.byHarness, { "codex-acp": 2, "doubao-acp": 1 });
  assert.deepEqual([...live.taskIds], ["bl-a--1.1"]);
  assert.deepEqual(parseLiveSessions(""), { total: 0, byHarness: {}, taskIds: new Set() });
  const ref = parseBudgetRefusals("max-new-per-hour-for-harness\t35\nmax-live-sessions\t2\n");
  assert.equal(ref.windowMinutes, 15);
  assert.equal(ref.total, 37);
  assert.deepEqual(ref.byReason, { "max-new-per-hour-for-harness": 35, "max-live-sessions": 2 });
  assert.equal(parseBudgetRefusals("").total, 0);
});

test("readSlotsSnapshot: claim pid 已死且无 worker 时，台账 running 卡不能让死槽位算 working/occupied", () => {
  const dir = fixture();
  try {
    const snap = readSlotsSnapshot({
      dispatchDir: dir, target: 4, now: NOW, aliveFn: () => false, readTail: () => "",
      workers: [], psRows: [], blueprintIndex: EMPTY_BLUEPRINTS,
      ledgerQuery: (sql) => {
        if (sql.includes("FROM task_ledger WHERE status='running'")) {
          return "bl-gamma-change--1.2\tgamma-change\t\t\t\n";
        }
        return "";
      },
    });
    const gamma = snap.slots.find((s) => s.slot === "slot-p1-5");
    assert.equal(gamma.status, "dead");
    assert.equal(snap.working, 0);
    assert.equal(snap.occupied, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("readSlotsSnapshot: 真实 working 与 preparing/live 会话分开报（claim 占用不算在跑）", () => {
  const dir = fixture();
  try {
    const prompt = ["任务: bl-alpha--1.2", "波次: w-1", "分支: drive/alpha", "THIS CARD (kind=implement)", "只允许改这些文件:", "- src/a.js", "验收判据:", "1. node --test src/a.test.mjs"].join("\\012");
    const psRows = parsePsTable([
      " 501 111 node /y/tide-run-backlog.mjs --changes alpha-change --harness doubao-acp --fleet pull-rework-alpha --repo /work/wt --cwd /work/wt",
      " 502 501 node /opt/homebrew/bin/facet chat --harness doubao --work /work/wt --model DeepSeek V4.1 Flash --agent tide-implementer --prompt " + prompt,
    ].join("\n"));
    const snap = readSlotsSnapshot({
      dispatchDir: dir, target: 4, now: NOW, aliveFn: () => true, readTail: () => "",
      workers: [{ pid: 111, slot: "slot-p1-3" }, { pid: 222, slot: "slot-p1-4" }, { pid: 333, slot: "slot-p1-5" }],
      psRows, blueprintIndex: EMPTY_BLUEPRINTS,
      ledgerQuery: (sql) => {
        if (sql.includes("session_budget_refusals")) return "max-new-per-hour-for-harness\t35\n";
        if (sql.includes("session_budget")) return "codex-acp\tbl-alpha--1.2\t2\ndoubao-acp\t\t1\n";
        return "";
      },
    });
    assert.equal(snap.working, 1); // alpha 有 facet chat；beta 的 claim 过期算 stale；gamma 只有 claim 算 preparing
    assert.equal(snap.preparing, 1);
    assert.equal(snap.stale, 1);
    assert.equal(snap.occupied, 3); // working + preparing + stale
    assert.equal(snap.liveSessions.total, 3);
    assert.deepEqual(snap.liveSessions.byHarness, { "codex-acp": 2, "doubao-acp": 1 });
    assert.equal(snap.liveSessions.slotsLive, 1);
    assert.equal(snap.slots.find((s) => s.slot === "slot-p1-3").live, true);
    assert.equal(snap.slots.find((s) => s.slot === "slot-p1-4").live, false);
    assert.deepEqual(snap.budgetRefusals, { windowMinutes: 15, total: 35, byReason: { "max-new-per-hour-for-harness": 35 } });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
