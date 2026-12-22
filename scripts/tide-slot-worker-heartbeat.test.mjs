// 槽位认领心跳：长任务期间续 at/mtime，防止 claim 被 TTL 回收后看板误判空闲。
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, rmSync, statSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { renewClaimFile, claimHeartbeatMs } from "./tide-slot-worker.mjs";

test("renewClaimFile: 续自己的 claim（更新 at/mtime）并拒绝覆盖别人的 claim", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "slot-hb-"));
  try {
    const file = path.join(dir, "rework%7Calpha");
    writeFileSync(file, JSON.stringify({ slot: "slot-p1-3", at: 1000, pid: 111 }));
    assert.equal(renewClaimFile(file, "slot-p1-3", 111, 5000), true);
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { slot: "slot-p1-3", at: 5000, pid: 111 });
    // 别人持有同一 key：不覆盖、返回 false
    writeFileSync(file, JSON.stringify({ slot: "slot-p1-4", at: 6000, pid: 222 }));
    assert.equal(renewClaimFile(file, "slot-p1-3", 111, 7000), false);
    assert.equal(JSON.parse(readFileSync(file, "utf8")).pid, 222);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("renewClaimFile: claim 文件被 TTL 清理后能重建；心跳间隔不超过 TTL/3", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "slot-hb-"));
  try {
    const file = path.join(dir, "rework%7Calpha");
    assert.equal(existsSync(file), false);
    assert.equal(renewClaimFile(file, "slot-p1-3", 111, 9000), true);
    assert.equal(existsSync(file), true);
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { slot: "slot-p1-3", at: 9000, pid: 111 });
    assert.ok(statSync(file).mtimeMs > 0);
    assert.equal(claimHeartbeatMs(600_000), 60_000);
    assert.equal(claimHeartbeatMs(3_000), 1_000);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
