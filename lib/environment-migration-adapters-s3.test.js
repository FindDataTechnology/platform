// environment-migration-adapters-s3 —— S3(对象存储) 迁移适配器，fake 客户端 + 真 tar 往返
// (openspec: virtualized-agent-environments, task 3.3b2)
//
// Run: node --test lib/environment-migration-adapters-s3.test.js

import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const { s3MigrationAdapters } = await import("./environment-migration-adapters-s3.js");
const { runMigration } = await import("./environment-migration-run.js");

const host = (id, extra = {}) => ({ hostId: id, capabilities: { browser: true }, capacity: { memMB: 4096 }, used: { memMB: 0 }, load: 1, ...extra });
const dead = [host("cur", { capabilities: { browser: false } }), host("alt", { load: 2 })];

function fakeS3() {
  const store = new Map();
  return {
    store,
    putObject: async (k, buf) => { store.set(k, buf); },
    getObject: async (k) => store.get(k) ?? null,
  };
}

test("S3 往返：源目录 tar → PUT → GET → 解到目标，内容一致，源仍在", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "envs3-"));
  try {
    const sourceRoot = path.join(root, "src");
    const targetRoot = path.join(root, "tgt");
    await mkdir(path.join(sourceRoot, "e1"), { recursive: true });
    await writeFile(path.join(sourceRoot, "e1", "app.db"), "s3-hello");
    await writeFile(path.join(sourceRoot, "e1", "note.txt"), "n");

    const s3 = fakeS3();
    const adapters = s3MigrationAdapters({ sourceRoot, targetRoot, bucket: "test-bucket", s3 });
    const r = await runMigration({ envId: "e1", currentHostId: "cur", required: { capabilities: ["browser"] }, candidates: dead, adapters });

    assert.equal(r.moved, true);
    assert.equal(r.target, "alt");
    assert.ok(s3.store.has(`env-snapshots/e1.tar`), "快照已 PUT 到对象存储");
    const tgt = path.join(targetRoot, "alt", "e1");
    assert.equal(await readFile(path.join(tgt, "app.db"), "utf8"), "s3-hello");
    assert.equal(await readFile(path.join(tgt, "note.txt"), "utf8"), "n");
    assert.ok(await readFile(path.join(sourceRoot, "e1", "app.db")), "源仍完整");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("源缺失 → snapshot_failed，未 PUT", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "envs3-"));
  try {
    const s3 = fakeS3();
    const adapters = s3MigrationAdapters({ sourceRoot: path.join(root, "src"), targetRoot: path.join(root, "tgt"), bucket: "b", s3 });
    const r = await runMigration({ envId: "ghost", currentHostId: "cur", required: { capabilities: ["browser"] }, candidates: dead, adapters });
    assert.equal(r.reason, "snapshot_failed");
    assert.equal(s3.store.size, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("快照对象不存在 → restore_failed，目标被丢弃", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "envs3-"));
  try {
    const sourceRoot = path.join(root, "src");
    const targetRoot = path.join(root, "tgt");
    await mkdir(path.join(sourceRoot, "e1"), { recursive: true });
    await writeFile(path.join(sourceRoot, "e1", "app.db"), "x");
    const s3 = fakeS3();
    // snapshot PUT then removed before restore
    const adapters = s3MigrationAdapters({ sourceRoot, targetRoot, bucket: "b", s3 });
    const origPut = s3.putObject;
    s3.putObject = async (k, buf) => { await origPut(k, buf); s3.store.delete(k); };
    const r = await runMigration({ envId: "e1", currentHostId: "cur", required: { capabilities: ["browser"] }, candidates: dead, adapters });
    assert.equal(r.reason, "restore_failed");
    assert.equal(r.rollback, "source_intact");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
