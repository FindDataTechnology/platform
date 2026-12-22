// 槽位快速退出的共享冷却 marker：一个槽位判定快速退出后，其他槽位在 TTL 内也跳过。
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  clearSlotCooldown,
  isSlotCooling,
  markSlotCooldown,
  slotCooldownFile,
} from "./tide-slot-worker.mjs";

test("slot cooldown: marker 共享读取、TTL 到期自动失效并清理", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "slot-cooldown-"));
  try {
    const key = "pool|component-library-base-ui";
    const file = slotCooldownFile(key, dir);
    assert.equal(isSlotCooling(key, { now: 1_000, dir }), false);
    assert.equal(markSlotCooldown(key, { now: 1_000, ms: 600_000, slot: "slot-1", dir }), true);
    assert.equal(existsSync(file), true);
    assert.equal(isSlotCooling(key, { now: 1_100, dir }), true, "另一个槽位读同一 marker 也必须跳过");
    assert.equal(isSlotCooling(key, { now: 601_000, dir }), false);
    assert.equal(existsSync(file), false, "过期的 marker 检查后应被删除");

    assert.equal(markSlotCooldown(key, { now: 1_000, ms: 600_000, slot: "slot-2", dir }), true);
    assert.equal(clearSlotCooldown(key, { dir }), true);
    assert.equal(isSlotCooling(key, { now: 1_100, dir }), false);
    assert.equal(clearSlotCooldown(key, { dir }), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});