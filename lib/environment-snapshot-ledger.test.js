// environment-snapshot-ledger —— per-env 快照/迁移台账 + RPO 计算
// (openspec: virtualized-agent-environments, 5.2)
//
// 挡的形态：无台账时编造 0、RPO 算错、迁移/快照混淆、读路径建表。
//
// Run: node --test lib/environment-snapshot-ledger.test.js

import assert from "node:assert/strict";
import { test } from "node:test";
import Database from "better-sqlite3";
import { tmpdir } from "node:os";
import path from "node:path";

const { recordEnvEvent, recoveryForEnv, attachRecovery, ensureEnvSnapshotLedger, openLedgerDb, RTO_TARGET_SECONDS, RTO_DEFINITION } = await import("./environment-snapshot-ledger.js");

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
  recordEnvEvent(db, { envId: "e1", kind: "migration", ref: "s3://b/e1.tar", target: "node-b", result: "ok", at: 2000 });
  const r = recoveryForEnv(db, "e1", 5000);
  assert.equal(r.lastSnapshotAt, 2000, "迁移成功含快照 → lastSnapshotAt=迁移时间");
  assert.deepEqual(r.lastMigration, { at: 2000, target: "node-b", result: "ok" });
});

test("无台账/无记录 → 全 null，不编造 0", () => {
  const fresh = new Database(":memory:"); // no tables created
  const r = recoveryForEnv(fresh, "ghost", 999);
  assert.equal(r.lastSnapshotAt, null);
  assert.equal(r.rpoSeconds, null);
  assert.equal(r.lastMigration, null);
});

test("有成功快照 → 可迁移（migratable=true，非仅单节点）", () => {
  const db = new Database(":memory:");
  recordEnvEvent(db, { envId: "e1", kind: "snapshot", ref: "s3://b/e1.tar", at: 1000 });
  const r = recoveryForEnv(db, "e1", 2000);
  assert.equal(r.migratable, true);
  assert.equal(r.singleNodeOnly, false);
});

test("无成功快照 → 如实标仅单节点不可迁移（不谎称可迁移）", () => {
  const db = new Database(":memory:");
  recordEnvEvent(db, { envId: "e1", kind: "snapshot", result: "failed", at: 1000 });
  const r = recoveryForEnv(db, "e1", 2000);
  assert.equal(r.migratable, false);
  assert.equal(r.singleNodeOnly, true, "仅有失败快照 = 仍只存在于单节点盘");
});

test("无台账(nothing recorded) → migratable/singleNodeOnly 为 null，不编造", () => {
  const db = new Database(":memory:");
  const r = recoveryForEnv(db, "ghost", 999);
  assert.equal(r.migratable, null);
  assert.equal(r.singleNodeOnly, null);
  assert.equal(recoveryForEnv(null, "ghost").singleNodeOnly, null);
});

test("attachRecovery 给每个 env 附 recovery，不改 environId", () => {
  const db = new Database(":memory:");
  recordEnvEvent(db, { envId: "e1", kind: "snapshot", at: 1000 });
  const envs = [{ envId: "e1" }, { envId: "e2" }];
  const out = attachRecovery(db, envs, 2000);
  assert.equal(out[0].recovery.lastSnapshotAt, 1000);
  assert.equal(out[1].recovery.lastSnapshotAt, null);
  assert.equal(out[0].envId, "e1");
  assert.equal(out[0].recovery.rto.targetSeconds, RTO_TARGET_SECONDS, "RTO 口径随读面透出");
  assert.equal(out[0].recovery.rto.measuredSeconds, null);
});

test("RTO 口径：声明 target，measured 无实测则 null（不拿快照→恢复时间差冒充恢复耗时）", () => {
  const db = new Database(":memory:");
  recordEnvEvent(db, { envId: "e1", kind: "snapshot", at: 1_000_000 });
  recordEnvEvent(db, { envId: "e1", kind: "restore", result: "ok", at: 1_060_000 });
  const r = recoveryForEnv(db, "e1", 2_000_000);
  assert.deepEqual(r.rto, {
    targetSeconds: RTO_TARGET_SECONDS,
    measuredSeconds: null,
    basis: "declared-target",
    definition: RTO_DEFINITION,
  });
  assert.ok(Number.isInteger(RTO_TARGET_SECONDS) && RTO_TARGET_SECONDS > 0, "target 是正整数政策值");
});

test("无台账时 RTO 口径仍可答：target 声明 + measured unknown", () => {
  const r = recoveryForEnv(new Database(":memory:"), "ghost", 1);
  assert.equal(r.rto.targetSeconds, RTO_TARGET_SECONDS);
  assert.equal(r.rto.measuredSeconds, null);
  assert.equal(r.rto.basis, "declared-target");
});

test("ensureEnvSnapshotLedger 幂等可重复调用", () => {
  const db = new Database(":memory:");
  ensureEnvSnapshotLedger(db);
  ensureEnvSnapshotLedger(db);
  const n = db.prepare("select count(*) c from sqlite_master where type='table' and name='env_snapshot_events'").get().c;
  assert.equal(n, 1);
});

test("openLedgerDb：未配置/空白/不存在路径 → null（不崩、不建库）", () => {
  assert.equal(openLedgerDb(undefined), null);
  assert.equal(openLedgerDb(""), null);
  assert.equal(openLedgerDb("   "), null);
  const missing = path.join(tmpdir(), `no-ledger-${process.pid}-${Date.now()}.db`);
  assert.equal(openLedgerDb(missing), null, "配置了但不存在的文件也不崩");
});
