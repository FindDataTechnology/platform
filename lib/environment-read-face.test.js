// environment-read-face —— 只读池/告警面组合
// (openspec: virtualized-agent-environments, tasks 1.2 / 2.5)
//
// Run: node --test lib/environment-read-face.test.js

import assert from "node:assert/strict";
import { test } from "node:test";
import Database from "better-sqlite3";

const { readPoolFace } = await import("./environment-read-face.js");
const { setPoolCap, allocateEnvironment } = await import("./environment-pool-store.js");
const { recordEnvEvent } = await import("./environment-snapshot-ledger.js");

test("从 store 读面：按用户出影子 + 汇总告警带属主", () => {
  const db = new Database(":memory:");
  setPoolCap(db, "u1", { memMB: 1000 });
  allocateEnvironment(db, { envId: "e1", userId: "u1", agentId: "a", dims: { memMB: 950 } });
  const face = readPoolFace({ storeDb: db, isHot: () => true, poolOf: (u) => (u === "u1" ? { memMB: 1000 } : {}) });
  assert.equal(face.environments.length, 1);
  assert.equal(face.byUser.u1.hotFloor.memMB, 950);
  assert.ok(face.alerts.length >= 1, "热集 950/1000 逼近上限应告警");
  assert.equal(face.alerts[0].userId, "u1", "告警带属主");
});

test("无 store 时回退到 registry 清单", () => {
  const registry = { all: () => [{ cellId: "c1", ownerEmail: "u1", state: "running", lastFootprintBytes: 100 * 1024 * 1024 }] };
  const face = readPoolFace({ registry, isHot: (id) => id === "c1", poolOf: () => ({ memMB: 1000 }) });
  assert.equal(face.environments.length, 1);
  assert.equal(face.environments[0].envId, "c1");
  assert.equal(face.byUser.u1.hotFloor.memMB, 100, "registry 的 owner 归到 userId 分组");
});

test("读面回答可迁移性：无快照 env 标仅单节点，有快照 env 可迁移", () => {
  const db = new Database(":memory:");
  setPoolCap(db, "u1", { memMB: 1000 });
  allocateEnvironment(db, { envId: "e1", userId: "u1", agentId: "a", dims: { memMB: 100 } });
  allocateEnvironment(db, { envId: "e2", userId: "u1", agentId: "b", dims: { memMB: 100 } });
  const ledger = new Database(":memory:");
  recordEnvEvent(ledger, { envId: "e2", kind: "snapshot", ref: "s3://b/e2.tar", at: 1000 });
  const face = readPoolFace({ storeDb: db, ledgerDb: ledger, poolOf: () => ({ memMB: 1000 }) });
  const byId = Object.fromEntries(face.environments.map((e) => [e.envId, e]));
  assert.equal(byId.e1.recovery.singleNodeOnly, true, "无成功快照 = 仅存在于单节点盘");
  assert.equal(byId.e1.recovery.migratable, false);
  assert.equal(byId.e2.recovery.migratable, true, "有快照 = 可迁移");
  assert.equal(byId.e2.recovery.singleNodeOnly, false);
});
