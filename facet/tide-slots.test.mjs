// 数字工位数据源：pull-claims + pull-plan + pull-slots.log tail + pgrep → 18 槽位快照。
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { readSlotsSnapshot, parseSlotLog } from "./tide-slots.js";

const NOW = 1_800_000_000_000;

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

test("readSlotsSnapshot: statuses (working/stale/dead/idle), plan queue, workers, log events", () => {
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
      exec: (cmd, args) => (args.includes("tide-slot-worker.mjs") ? "11\n22\n33\n" : args.includes("tide-slot-supervisor.sh") ? "99\n" : ""),
    });
    assert.equal(snap.ok, true);
    assert.equal(snap.workers, 3);
    assert.equal(snap.supervisors, 1);
    assert.equal(snap.claims, 3);
    assert.equal(snap.queue, 2);
    assert.equal(snap.slots.length, 18); // padded with idle placeholders to target
    const by = Object.fromEntries(snap.slots.filter((s) => s.slot).map((s) => [s.slot, s]));
    assert.equal(by["slot-p1-3"].status, "working");
    assert.equal(by["slot-p1-3"].mode, "rework");
    assert.equal(by["slot-p1-3"].change, "alpha-change");
    assert.equal(by["slot-p1-3"].priority, 5);
    assert.equal(by["slot-p1-3"].completions, 1);
    assert.equal(by["slot-p1-3"].avgSecs, 110);
    assert.equal(by["slot-p1-3"].ageMs, 30_000);
    assert.equal(by["slot-p1-4"].status, "stale"); // alive but age > TTL 10min
    assert.equal(by["slot-p1-5"].status, "dead"); // pid not alive
    assert.equal(snap.slots.filter((s) => s.status === "idle").length, 15);
    assert.equal(snap.planPreview[0].changeId, "alpha-change");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("readSlotsSnapshot: missing dispatch dir / log degrades to all-idle without throwing", () => {
  const snap = readSlotsSnapshot({ dispatchDir: "/nonexistent-slots-dir", target: 4, now: NOW, readTail: () => "", exec: () => "" });
  assert.equal(snap.ok, true);
  assert.equal(snap.claims, 0);
  assert.equal(snap.workers, 0);
  assert.equal(snap.slots.length, 4);
  assert.ok(snap.slots.every((s) => s.status === "idle"));
});
