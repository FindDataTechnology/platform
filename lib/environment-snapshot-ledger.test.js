// environment-snapshot-ledger —— per-env 快照/迁移台账 + RPO 计算
// (openspec: virtualized-agent-environments, 5.2)
//
// 挡的形态：无台账时编造 0、RPO 算错、迁移/快照混淆、读路径建表。
//
// Run: node --test lib/environment-snapshot-ledger.test.js

import assert from "node:assert/strict";
import { test } from "node:test";
import Database from "better-sqlite3";

const { recordEnvEvent, recoveryForEnv, attachRecovery, ensureEnvSnapshotLedger } = await import("./environment-snapshot-ledger.js");

test("记录快照后 recoveryForEnv 给出 lastSnapshotAt 与 rpoSeconds", () => {
  const db = new Database(":memory:");
  recordEnvEvent(db, { envId: "e1", kind: "snapshot", ref: "s3://b/e1.tar", sha: "abc", at: 1_000_000 });
  const r = recoveryForEnv(db, "e1", 1_000_000 + 3600_000);
  assert.equal(r.lastSnapshotAt, 1_000_000);
  assert.equal(r.rpoSeconds, 3600, "RPO = now - lastSnapshotAt 秒");
  assert.equal(r.lastSnapshotRef, "s3://b/e1.tar");
});

test("迁移事件进 lastMigration；失败的快照不计为 lastSnapshot", () => {
  const db = new Database(":memory:");
  recordEnvEvent(db, { envId: "e1", kind: "snapshot", ref: "x", result: "failed", at: 1000 });
  recordEnvEvent(db, { envId: "e1", kind: "migration", ref: "s3://b/e1.tar", target: "cheap-5", result: "ok", at: 2000 });
  const r = recoveryForEnv(db, "e1", 5000);
  assert.equal(r.lastSnapshotAt, 2000, "迁移成功含快照 → lastSnapshotAt=迁移时间");
  assert.deepEqual(r.lastMigration, { at: 2000, target: "cheap-5", result: "ok" });
});

test("无台账/无记录 → 全 null，不编造 0", () => {
  const fresh = new Database(":memory:"); // no tables created
  const r = recoveryForEnv(fresh, "ghost", 999);
  assert.equal(r.lastSnapshotAt, null);
  assert.equal(r.rpoSeconds, null);
  assert.equal(r.lastMigration, null);
});

test("attachRecovery 给每个 env 附 recovery，不改 environId", () => {
  const db = new Database(":memory:");
  recordEnvEvent(db, { envId: "e1", kind: "snapshot", at: 1000 });
  const envs = [{ envId: "e1" }, { envId: "e2" }];
  const out = attachRecovery(db, envs, 2000);
  assert.equal(out[0].recovery.lastSnapshotAt, 1000);
  assert.equal(out[1].recovery.lastSnapshotAt, null);
  assert.equal(out[0].envId, "e1");
});

test("ensureEnvSnapshotLedger 幂等可重复调用", () => {
  const db = new Database(":memory:");
  ensureEnvSnapshotLedger(db);
  ensureEnvSnapshotLedger(db);
  const n = db.prepare("select count(*) c from sqlite_master where type='table' and name='env_snapshot_events'").get().c;
  assert.equal(n, 1);
});
