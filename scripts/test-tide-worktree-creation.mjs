import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const read = (name) => fs.readFileSync(path.join(HERE, name), "utf8");

test("创建入口统一登记：drive 与 slot-worker 都经 tide-worktree-registry/ensureManagedWorktree", () => {
  for (const name of ["tide-drive.mjs", "tide-slot-worker.mjs"]) {
    const src = read(name);
    assert.match(src, /tide-worktree-registry/, `${name} 必须引用登记表模块`);
    assert.match(src, /ensureManagedWorktree\s*\(/, `${name} 必须调用 ensureManagedWorktree`);
    assert.doesNotMatch(src, /"worktree"\s*,\s*"add"/, `${name} 不得再直接 git worktree add 绕过登记表`);
    assert.doesNotMatch(src, /worktree\s+add/, `${name} 不应保留直接创建树的旧写法`);
  }
  const drive = read("tide-drive.mjs");
  assert.match(drive, /reused:\s*true/, "已存在历史树只读复用，不登记");
  assert.match(drive, /defaultWorktreeRoot\s*\(/, "新树落在托管根");
  const slot = read("tide-slot-worker.mjs");
  assert.match(slot, /markQuarantined\s*\(/, "坏树隔离后旧登记项转 quarantined");
  assert.match(slot, /quarantinedTo/, "隔离位置留痕");
});

test("launcher 清理入口：drive 树走 maintenance --apply，坏树 zombie-only 保留，旧 GC --apply 退役", () => {
  const launch = read("tide-launch.sh");
  assert.match(launch, /tide-worktree-maintenance\.mjs\\?["']?\s+--apply/, "launcher 必须调用维护脚本");
  assert.doesNotMatch(launch, /tide-worktree-gc\.mjs\\?["']?\s+--apply/, "launcher 不得再调用旧 GC 普通 --apply");
  assert.match(launch, /tide-worktree-gc\.mjs\\?["']?\s+--zombie-only\s+--apply/, "quarantine 坏树回收保留");
  const gc = read("tide-worktree-gc.mjs");
  assert.match(gc, /retired/i);
  assert.match(gc, /refused:\s*true/);
});

test("maintenance 源文包含规格要求的判据/动作/审计锚点", () => {
  const src = read("tide-worktree-maintenance.mjs");
  for (const token of ["retire_requested", "archive", "tide-worktree-registry", "events.jsonl", "--apply", "--retire", "worktree_removed"]) {
    assert.ok(src.includes(token), `maintenance 源文缺 ${token}`);
  }
  const reg = read("lib/tide-worktree-registry.mjs");
  for (const fn of ["defaultWorktreeRoot", "managedWorktreePath", "ensureManagedWorktree", "readRegistryEntries", "findEntryByPath", "updateEntry", "markRetireRequested", "assessManagedWorktree", "writeOwnerMarker", "verifyOwnerMarker"]) {
    assert.match(reg, new RegExp(`export function ${fn}\\b`), `registry 缺少导出 ${fn}`);
  }
});
