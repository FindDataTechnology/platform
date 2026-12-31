// sh5-decision-delivery-e2e — 三态决策送达 e2e：真库 + 真生产钩子。
//
// 【假的是什么 / 真的是什么】
//   - 假的：runtime 执行缝（turn 执行器 / task-engine 真回合）。测试不起真回合，
//     engineFacade 只实现 addOnFinished(fn) 来捕获生产注册的完成回调。
//   - 真的：db.js 的 initDb() 迁移（临时 sqlite）；createFleetDatabase() 真
//     fleet / member / decision 行；attachFleetOnFinished（server.js 启动时挂载
//     的同一个函数，不是测试自造的 hook 副本）；turnDeliversDecisions /
//     isDeliverableDecision 判据；listDecisions / renderDecisionSegment /
//     markDelivered 的真 SQL。
//
// 覆盖两个 change 的上线未勾项：
//   - distinguish-edge-turns-from-decision-delivery 4.3/4.4：edge 回合不吞裁决，
//     patrol / manual-delivery 回合照常送达。
//   - exclude-revoked-rulings-from-delivery 4.3/4.4：撤销窗口内的条目在投递查询、
//     注入段、标记选取三处都不出现。
//
// Run: node --test test/sh5-decision-delivery-e2e.test.mjs

import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "sh5-e2e-"));
// db.js 在模块加载时读 DB_PATH（db.js:20），必须在 import 之前设到临时目录。
process.env.DB_PATH = path.join(TMP, "app.db");
process.env.PLATFORM_DATA_DIR = TMP;

const quietLog = console.log;
console.log = () => {};
const dbModule = await import("../db.js");
await dbModule.initDb();
const { createFleetDatabase } = await import("../server/routes/fleets-db.js");
const { renderDecisionSegment } = await import("../server/fleet-decisions.js");
const { attachFleetOnFinished } = await import("../server/fleet-onfinished.js");
console.log = quietLog;

const here = path.dirname(fileURLToPath(import.meta.url));
const SERVER_JS = path.join(here, "..", "server.js");

const openedDbs = [];
let seq = 0;

function freshFleetDb() {
  const file = path.join(TMP, `fleets-${++seq}.db`);
  const db = createFleetDatabase({ file });
  db.createFleet({ id: "f1", name: "E2E", ownerEmail: "e2e@example.com" });
  db.createMember({
    id: "m1",
    fleetId: "f1",
    title: "Post",
    targetKind: "persona",
    targetId: "persona-1",
  });
  openedDbs.push(db);
  return db;
}

function seedApproved(db, id, memberId = "m1") {
  db.appendDecision({
    id,
    fleetId: "f1",
    memberId,
    question: `Q ${id}`,
    options: [{ value: "a", label: "A" }],
  });
  db.transitionDecision(id, "open", {
    state: "approved",
    resolution: { kind: "approve", choice: "a" },
    resolvedAt: Date.now(),
  });
  return db.getDecision(id);
}

// 最小 engine 缝：只实现 addOnFinished，捕获生产钩子注册的完成回调。
// 钩子本体、判据、库都是生产代码；这里不重写任何 hook 逻辑。
function runFinishedTask(db, task) {
  const captured = {};
  const engine = {
    addOnFinished(fn) {
      captured.onFinished = fn;
    },
  };
  attachFleetOnFinished(engine, db);
  assert.equal(
    typeof captured.onFinished,
    "function",
    "attachFleetOnFinished 必须向 engine 注册一个 onFinished 回调",
  );
  captured.onFinished(task);
}

function doneTask(mode, memberId = "m1", extra = {}) {
  return {
    id: `task-${mode}-${++seq}`,
    state: "done",
    deliveryMode: mode,
    sessionId: `sess-${seq}`,
    sourceTag: { memberId, fleetId: "f1" },
    ...extra,
  };
}

test.after(() => {
  for (const db of openedDbs) {
    try {
      db.close();
    } catch {
      /* already closed */
    }
  }
  fs.rmSync(TMP, { recursive: true, force: true });
});

// ① edge 回合（dispatch/接棒/扇出/唤醒）完成后，裁决不得被吞：delivered_at 仍为
//    NULL，且仍出现在「待该岗位送达」查询里。对应 edge change 4.3 负例。
test("① edge done turn: ruling stays delivered_at NULL and remains pending-delivery", () => {
  const db = freshFleetDb();
  seedApproved(db, "d-edge");

  runFinishedTask(db, doneTask("edge"));

  const row = db.getDecision("d-edge");
  assert.equal(row.deliveredAt, null, "edge 回合不得把裁决标记为已送达");
  assert.equal(row.state, "approved", "状态保留 approved，不得翻成 delivered");
  const pending = db.listDecisions({ fleetId: "f1", pendingDeliveryFor: "m1" });
  assert.ok(
    pending.some((d) => d.id === "d-edge"),
    "edge 回合后裁决仍须列在待送达查询结果里",
  );
});

// ② patrol 回合：正常送达，标记后退出待送达队列。对应 edge change 4.3 正例。
test("② patrol done turn: ruling marked delivered, drops out of pending", () => {
  const db = freshFleetDb();
  seedApproved(db, "d-patrol");

  runFinishedTask(db, doneTask("patrol"));

  const row = db.getDecision("d-patrol");
  assert.ok(row.deliveredAt != null, "patrol 回合必须标记已送达");
  const pending = db.listDecisions({ fleetId: "f1", pendingDeliveryFor: "m1" });
  assert.equal(pending.length, 0, "送达后待送达队列不应再含该条");
});

// ③ manual-delivery 回合（手动「立即执行」）：照常标记。对应 edge change 4.4 回归。
test("③ manual-delivery done turn: ruling marked delivered", () => {
  const db = freshFleetDb();
  seedApproved(db, "d-manual");

  runFinishedTask(db, doneTask("manual-delivery"));

  const row = db.getDecision("d-manual");
  assert.ok(row.deliveredAt != null, "manual-delivery 回合必须标记已送达");
  const pending = db.listDecisions({ fleetId: "f1", pendingDeliveryFor: "m1" });
  assert.equal(pending.length, 0);
});

// ④ 撤销窗口内的条目：投递查询、注入段、markDelivered 三处都不出现；另一条正常
//    裁决照常送达，被撤条 delivered_at 仍 NULL。对应 revoked change 4.3 三态中的
//    「已撤销不送」。
test("④ revoked ruling: excluded from pending query, segment, and markDelivered", () => {
  const db = freshFleetDb();
  seedApproved(db, "d-keep");
  seedApproved(db, "d-revoked");
  db.transitionDecision("d-revoked", "approved", { revokedAt: Date.now() });

  // 处 1：listDecisions({ pendingDeliveryFor }) —— SQL 过滤 revoked_at IS NULL。
  const pending = db.listDecisions({ fleetId: "f1", pendingDeliveryFor: "m1" });
  assert.deepEqual(
    pending.map((d) => d.id),
    ["d-keep"],
    "待送达查询不得返回已撤销条目",
  );

  // 处 2：renderDecisionSegment —— 从全量已决列表渲染，撤销条不得进入注入段。
  const all = db.listDecisions({ fleetId: "f1", memberId: "m1" });
  const segment = renderDecisionSegment(all);
  assert.ok(segment, "存在可送达条目时注入段不得为 null");
  assert.ok(segment.includes("Q d-keep"), "正常裁决必须出现在注入段");
  assert.ok(!segment.includes("d-revoked"), "已撤销裁决不得出现在注入段");

  // 处 3：markDelivered —— 只选未撤销条目；正常条送达，撤销条保持 NULL。
  const marked = db.markDelivered("m1", { sessionId: "sess-m" });
  assert.equal(marked, 1, "只应有一条未撤销裁决被标记");
  const kept = db.getDecision("d-keep");
  const revoked = db.getDecision("d-revoked");
  assert.ok(kept.deliveredAt != null, "正常裁决照常送达");
  assert.equal(revoked.deliveredAt, null, "已撤销裁决不得被 markDelivered 标记");
  assert.equal(revoked.state, "approved", "撤销条保留原终局，不回 open");
});

// ⑤ 钩子接线自证：attachFleetOnFinished 就是 server.js 启动时挂载的生产函数
//    （源码断言 server.js import 了 ./server/fleet-onfinished.js）；经同一钩子，
//    edge 不标记、patrol 标记。对应两个 change 4.4 的合并验收口径。
test("⑤ production hook wiring: server.js imports attachFleetOnFinished; edge skips, patrol marks", () => {
  const source = fs.readFileSync(SERVER_JS, "utf8");
  assert.match(
    source,
    /import\s*\{\s*attachFleetOnFinished\s*\}\s*from\s*["']\.\/server\/fleet-onfinished\.js["']/,
    "server.js 必须 import 共享的 ./server/fleet-onfinished.js",
  );
  assert.ok(
    source.includes("attachFleetOnFinished(engine, fleetLanesDb)"),
    "server.js 启动钩子处必须调用 attachFleetOnFinished",
  );

  const dbEdge = freshFleetDb();
  seedApproved(dbEdge, "w-edge");
  runFinishedTask(dbEdge, doneTask("edge", "m1"));
  assert.equal(
    dbEdge.getDecision("w-edge").deliveredAt,
    null,
    "经生产钩子：edge 回合不得标记",
  );

  const dbPatrol = freshFleetDb();
  seedApproved(dbPatrol, "w-patrol");
  runFinishedTask(dbPatrol, doneTask("patrol", "m1"));
  assert.ok(
    dbPatrol.getDecision("w-patrol").deliveredAt != null,
    "经生产钩子：patrol 回合必须标记",
  );
});

// ⑥ 保守兜底：无 deliveryMode 的未知 done 回合不标记（裁决留给下一个确定的送达
//    回合，不被吞）。spec: 无法判定是否送达时不标记。
test("⑥ unknown deliveryMode done turn: conservative, does not mark", () => {
  const db = freshFleetDb();
  seedApproved(db, "d-unknown");

  runFinishedTask(db, doneTask(undefined));

  const row = db.getDecision("d-unknown");
  assert.equal(row.deliveredAt, null, "未知回合不得标记送达");
  const pending = db.listDecisions({ fleetId: "f1", pendingDeliveryFor: "m1" });
  assert.ok(pending.some((d) => d.id === "d-unknown"));
});
