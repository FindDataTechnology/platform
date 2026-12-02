// environment-migration-adapters-fs —— 真实文件系统迁移（快照→重建→恢复→完整性）
// 与执行器 runMigration 串起来，用真临时目录真跑。
// (openspec: virtualized-agent-environments, task 3.3b)
//
// Run: node --test lib/environment-migration-adapters-fs.test.js

import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const { fsMigrationAdapters } = await import("./environment-migration-adapters-fs.js");
const { runMigration } = await import("./environment-migration-run.js");

const host = (id, extra = {}) => ({ hostId: id, capabilities: { browser: true }, capacity: { memMB: 4096 }, used: { memMB: 0 }, load: 1, ...extra });
const dead = [host("cur", { capabilities: { browser: false } }), host("alt", { load: 2 })];

async function workspace() {
  const root = await mkdtemp(path.join(tmpdir(), "envmig-"));
  return {
    root,
    sourceRoot: path.join(root, "src"),
    snapshotRoot: path.join(root, "snap"),
    targetRoot: path.join(root, "tgt"),
  };
}

test("真实迁移：源目录 → 快照 → 目标重建 → resume，内容与 app.db 一致，源仍在", async () => {
  const w = await workspace();
  try {
    const src = path.join(w.sourceRoot, "e1");
    await mkdir(src, { recursive: true });
    await writeFile(path.join(src, "app.db"), "hello-db");
    await writeFile(path.join(src, "note.txt"), "hi");

    const adapters = fsMigrationAdapters({ sourceRoot: w.sourceRoot, snapshotRoot: w.snapshotRoot, targetRoot: w.targetRoot });
    const r = await runMigration({ envId: "e1", currentHostId: "cur", required: { capabilities: ["browser"] }, candidates: dead, adapters });

    assert.equal(r.moved, true);
    assert.equal(r.target, "alt");
    const tgt = path.join(w.targetRoot, "alt", "e1");
    assert.equal(await readFile(path.join(tgt, "app.db"), "utf8"), "hello-db");
    assert.equal(await readFile(path.join(tgt, "note.txt"), "utf8"), "hi");
    assert.ok(existsSync(path.join(w.sourceRoot, "e1", "app.db")), "源在迁移后仍完整（未删源）");
  } finally {
    await rm(w.root, { recursive: true, force: true });
  }
});

test("源不存在 → 快照失败，源未动、目标未建", async () => {
  const w = await workspace();
  try {
    const adapters = fsMigrationAdapters({ sourceRoot: w.sourceRoot, snapshotRoot: w.snapshotRoot, targetRoot: w.targetRoot });
    const r = await runMigration({ envId: "ghost", currentHostId: "cur", required: { capabilities: ["browser"] }, candidates: dead, adapters });
    assert.equal(r.moved, false);
    assert.equal(r.reason, "snapshot_failed");
    assert.ok(!existsSync(path.join(w.targetRoot, "alt", "ghost")), "目标未建");
  } finally {
    await rm(w.root, { recursive: true, force: true });
  }
});

test("有进行中回合 → 排空优先，完全不触碰适配器（无快照、无目标）", async () => {
  const w = await workspace();
  try {
    await mkdir(path.join(w.sourceRoot, "e1"), { recursive: true });
    await writeFile(path.join(w.sourceRoot, "e1", "app.db"), "x");
    const adapters = fsMigrationAdapters({ sourceRoot: w.sourceRoot, snapshotRoot: w.snapshotRoot, targetRoot: w.targetRoot });
    const r = await runMigration({ envId: "e1", currentHostId: "cur", required: { capabilities: ["browser"] }, candidates: dead, busy: true, adapters });
    assert.equal(r.reason, "drain_first");
    assert.ok(!existsSync(w.snapshotRoot), "未创建快照");
    assert.ok(!existsSync(path.join(w.targetRoot, "alt", "e1")), "未建目标");
  } finally {
    await rm(w.root, { recursive: true, force: true });
  }
});
