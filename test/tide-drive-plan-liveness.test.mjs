import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mergePlan } from "../scripts/lib/pull-plan.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8");

test("pull-plan TTL 覆盖最坏 drive 长拍（30min 内保留，过期丢弃）", () => {
  const now = 1_800_000_000_000;
  const fresh = { changeId: "c-fresh", mode: "pool", at: now - 25 * 60 * 1000 };
  const stale = { changeId: "c-stale", mode: "pool", at: now - 31 * 60 * 1000 };
  assert.equal(mergePlan([fresh], [], { now }).length, 1, "25min 前的计划条目应保留");
  assert.equal(mergePlan([stale], [], { now }).length, 0, "31min 前的计划条目应过期");
  const next = { changeId: "c-next", mode: "rework", at: now };
  assert.deepEqual(mergePlan([fresh], [next], { now }).map((e) => e.changeId), ["c-next", "c-fresh"]);
});

test("slot worker fail-closed：先 stash -u 再 merge，冲突隔离旧 HEAD", () => {
  const src = read("scripts/tide-slot-worker.mjs");
  assert.match(src, /"merge", "origin\/main", "--no-edit", "-q"/);
  assert.match(src, /"stash", "push", "-u", "-q"/);
  assert.match(src, /tide-quarantine/);
  assert.match(src, /fail-closed/);
});

test("drive 规划热路径不再按 change 对 task_events 做 LIKE 全表扫", () => {
  const src = read("scripts/tide-drive.mjs");
  assert.ok(!src.includes("task_id LIKE 'bl-${changeId"), "不得保留逐 change 的 task_events LIKE 扫描");
  assert.match(src, /lastBlockAtByChange/);
  assert.match(src, /forcedRedoTaskIdsOf/);
  assert.match(src, /dispatchStrategy\.name === "pull"/);
});

test("slot supervisor 独立补槽脚本存在且按 TIDE_SLOT_TARGET 补足", () => {
  const rel = "scripts/tide-slot-supervisor.sh";
  assert.ok(existsSync(path.join(ROOT, rel)), "缺少独立补槽脚本");
  const src = read(rel);
  assert.match(src, /TIDE_SLOT_TARGET/);
  assert.match(src, /tide-slot-worker\.mjs/);
  assert.match(src, /slot-supervisor\.pid/);
});