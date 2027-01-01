// environment-loss-drill —— 节点丢失演练：快照→销毁源→异机重建→身份零漂移
// (openspec: virtualized-agent-environments, task 3.3b；真实 fs/S3 适配器)
//
// Run: node --test lib/environment-loss-drill.test.js

import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const { runNodeLossDrill, tamperIdentityFile, makeManifest, diffManifests } = await import("./environment-loss-drill.js");
const { fsMigrationAdapters } = await import("./environment-migration-adapters-fs.js");
const { s3MigrationAdapters } = await import("./environment-migration-adapters-s3.js");

const host = (id, extra = {}) => ({ hostId: id, capabilities: { node: true }, capacity: { memMB: 4096 }, used: { memMB: 0 }, load: 1, ...extra });
// The source host is LOST: nothing declared → unknown ≠ eligible (the real decision half).
const dead = [host("lost-node", { capabilities: {} }), host("target-node", { load: 2 })];
const required = { capabilities: ["node"] };

function fakeS3() {
  const store = new Map();
  return {
    store,
    putObject: async (k, buf) => { store.set(k, buf); },
    getObject: async (k) => store.get(k) ?? null,
  };
}

test("fs 适配器真机演练：快照→销毁源→异根重建→resume→身份零漂移", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "drill-fs-"));
  try {
    const sourceRoot = path.join(root, "src");
    const targetRoot = path.join(root, "tgt");
    const snapshotRoot = path.join(root, "snap");
    const adapters = () => fsMigrationAdapters({ sourceRoot, targetRoot, snapshotRoot });
    const r = await runNodeLossDrill({
      seedRoot: sourceRoot, sourceAdapters: adapters(), targetAdapters: adapters(),
      envId: "e1", required, candidates: dead, currentHostId: "lost-node",
    });
    assert.equal(r.ok, true, JSON.stringify(r.evidence?.drift ?? r));
    assert.equal(r.evidence.identityNoDrift, true);
    assert.equal(r.evidence.sourceDestroyed, true);
    assert.equal(r.evidence.target, "target-node");
    assert.ok(await stat(r.evidence.rebuiltPath).then(() => true), "重建目录存在");
    assert.equal(await stat(path.join(sourceRoot, "e1")).then(() => true).catch(() => false), false, "源已被销毁（节点丢失）");
    assert.equal(r.evidence.manifestMatch.db.quickCheck, "ok");
    assert.equal(r.evidence.manifestMatch.db.drillKvRows, 5);
    assert.ok(r.evidence.rtoSeconds >= 0, "测量了恢复耗时");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("负例：快照前被篡改 → 校验必须失败（判据会在真实数据上触发）", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "drill-bad-"));
  try {
    const sourceRoot = path.join(root, "src");
    const targetRoot = path.join(root, "tgt");
    const snapshotRoot = path.join(root, "snap");
    const adapters = () => fsMigrationAdapters({ sourceRoot, targetRoot, snapshotRoot });
    const r = await runNodeLossDrill({
      seedRoot: sourceRoot, sourceAdapters: adapters(), targetAdapters: adapters(),
      envId: "e2", required, candidates: dead, currentHostId: "lost-node",
      tamperSeeded: tamperIdentityFile,
    });
    assert.equal(r.ok, false, "篡改必须被检出");
    assert.ok(r.evidence.drift.some((d) => d.kind === "content_changed" && d.file === "identity.json"));
    assert.equal(r.evidence.identityNoDrift, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("无合格目标 → 规划阶段拒绝，不触碰任何适配器", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "drill-none-"));
  try {
    const adapters = () => fsMigrationAdapters({ sourceRoot: path.join(root, "src"), targetRoot: path.join(root, "tgt"), snapshotRoot: path.join(root, "snap") });
    const r = await runNodeLossDrill({ seedRoot: path.join(root, "src"), sourceAdapters: adapters(), targetAdapters: adapters(), envId: "e3", required, candidates: [host("lost-node", { capabilities: {} })], currentHostId: "lost-node" });
    assert.equal(r.ok, false);
    assert.equal(r.stage, "plan");
    // Unknown capability ≠ eligible; the reason distinguishes a probe gap from "none fit".
    assert.equal(r.reason, "unknown");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("S3 适配器演练（fake 客户端 + 真 tar）：快照 PUT→源销毁→GET 重建→身份零漂移", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "drill-s3-"));
  try {
    const sourceRoot = path.join(root, "src");
    const targetRoot = path.join(root, "tgt");
    const s3 = fakeS3();
    const adapters = () => s3MigrationAdapters({ sourceRoot, targetRoot, bucket: "drill-bucket", prefix: "env-snapshots", s3 });
    const r = await runNodeLossDrill({
      seedRoot: sourceRoot, sourceAdapters: adapters(), targetAdapters: adapters(),
      envId: "e4", required, candidates: dead, currentHostId: "lost-node",
    });
    assert.equal(r.ok, true, JSON.stringify(r.evidence?.drift ?? r));
    assert.ok(s3.store.has("env-snapshots/e4.tar"), "快照已上传对象存储");
    assert.equal(r.evidence.identityNoDrift, true);
    assert.equal(r.evidence.manifestMatch.db.quickCheck, "ok");
    assert.equal(r.evidence.manifestMatch.db.drillKvRows, 5);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("manifest 对缺失 app.db 诚实报 missing，diff 抓得到", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "drill-miss-"));
  try {
    await mkdir(path.join(root, "e5"), { recursive: true });
    await writeFile(path.join(root, "e5", "identity.json"), "{}");
    const m = await makeManifest(path.join(root, "e5"));
    assert.equal(m.db.quickCheck, "missing");
    const seeded = { files: { "identity.json": "x" }, db: { quickCheck: "ok", drillKvRows: 5, identityRows: 1 }, identity: { envId: "e5", seededAt: 1, marker: "scratch-drill-env" } };
    const d = diffManifests(seeded, m);
    assert.equal(d.ok, false);
    assert.ok(d.drift.some((x) => x.kind === "db_differs" && x.field === "quickCheck"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
