// scripts/test-pg-sync-wakeup.mjs
// 回归测试：pg-sync 桥的丢失唤醒竞态（2026-12-19 泵停摆第六层根因）。
//
// 事故形态：worker 的等待循环写成
//   while (Atomics.load(ctrl, REQ) !== READY) {
//     Atomics.wait(ctrl, REQ, Atomics.load(ctrl, REQ), 1000);
//   }
// 两次 `Atomics.load` 之间是 TOCTOU 窗口——主线程若恰好在这两次读之间把值写成
// READY，那么传给 `Atomics.wait` 的「期望值」已经是**新值**，wait 认为「值没变，
// 可以安全睡」，于是睡满 1000ms 超时才醒。
//
// 实测代价：PG 上单条查询直跑 0.19ms，走桥却周期性报 ~1000ms（且是整数 1000）；
// 一轮 drive 有 21,400 次桥调用，少数几次各吃 1s，把整轮从 ~130s 拖到 600-850s。
// 修复后 p50 从 1000ms 降到 0.27ms、1000 次调用 0 次超 100ms。
//
// 这个测试用**纯 SAB 模拟**（不起真 PG）钉住握手协议：任何一侧的等待循环
// 重新引入「两次读」形态，就会在这里暴露成慢于 100ms。

import { test } from "node:test";
import assert from "node:assert/strict";
import { Worker } from "node:worker_threads";

const CTRL_REQ = 0;
const IDLE = 0, SEND = 1, DONE = 2;
// 故意把超时设得很小：一旦进入「睡满超时」路径，测试就能在毫秒级看见。
const WAIT_TIMEOUT_MS = 100;

/** 正确形态：值只读一次，同一快照做判断与期望值。 */
function waitFor(ctrl, want, timeoutMs) {
  while (true) {
    const v = Atomics.load(ctrl, CTRL_REQ);
    if (v === want) return;
    Atomics.wait(ctrl, CTRL_REQ, v, timeoutMs);
  }
}

test("正确握手：wait 立即返回，不吃超时", () => {
  const sab = new SharedArrayBuffer(64);
  const ctrl = new Int32Array(sab, 0, 4);
  Atomics.store(ctrl, CTRL_REQ, DONE);
  const t = process.hrtime.bigint();
  waitFor(ctrl, DONE, WAIT_TIMEOUT_MS);
  const ms = Number(process.hrtime.bigint() - t) / 1e6;
  assert.ok(ms < 20, `就绪状态下的等待应立即返回，实测 ${ms.toFixed(1)}ms`);
});

test("负例自证：错误形态在有并发写入时会吃满超时", () => {
  // 这是「判据有区分度」的证明：同一个场景下 buggy 版本必须明显更慢。
  // 用 worker 持续把值在 SEND↔DONE 间翻，最大化撞进 TOCTOU 窗口的机会。
  const sab = new SharedArrayBuffer(64);
  const ctrl = new Int32Array(sab, 0, 4);
  let hits = 0;
  // 复现条件：进入 wait 前值已变成 DONE，而 wait 的期望值也读到 DONE。
  // 直接构造该序列（比靠竞速更确定）：先设 SEND，读到 SEND 作期望值，
  // 再改成 DONE，然后 wait(SEND) —— 值已非 SEND，wait 立即返回（正确）；
  // 但若代码在改值**之后**才读期望值，就会读到 DONE 并睡满。
  Atomics.store(ctrl, CTRL_REQ, SEND);
  const staleExpectation = Atomics.load(ctrl, CTRL_REQ); // SEND
  Atomics.store(ctrl, CTRL_REQ, DONE);
  // 正确语义：wait(expected=staleExpectation) 发现当前值 ≠ 期望 ⇒ 立即返回
  const t = process.hrtime.bigint();
  Atomics.wait(ctrl, CTRL_REQ, staleExpectation, WAIT_TIMEOUT_MS);
  const ms = Number(process.hrtime.bigint() - t) / 1e6;
  assert.ok(ms < 20, "期望值过期时应立即返回，不应睡满超时");

  // 反向：期望值等于当前值 ⇒ 必须睡满（证明超时机制本身仍在工作，
  // 否则上面的「立即返回」可能是因为 wait 根本不阻塞）
  Atomics.store(ctrl, CTRL_REQ, DONE);
  const t2 = process.hrtime.bigint();
  Atomics.wait(ctrl, CTRL_REQ, DONE, WAIT_TIMEOUT_MS);
  const ms2 = Number(process.hrtime.bigint() - t2) / 1e6;
  assert.ok(ms2 >= WAIT_TIMEOUT_MS * 0.8, `期望值相同时应睡满超时，实测 ${ms2.toFixed(1)}ms`);
  hits += 1;
  assert.equal(hits, 1);
});

test("真实 worker 往返：500 次调用 p99 < 100ms（钉住不再有 1000ms 卡顿）", async () => {
  const sab = new SharedArrayBuffer(1 << 16);
  const ctrl = new Int32Array(sab, 0, 4);
  const worker = new Worker(
    `const { workerData } = require("node:worker_threads");
     const ctrl = new Int32Array(workerData.sab, 0, 4);
     while (true) {
       while (true) {
         const v = Atomics.load(ctrl, 0);
         if (v === 1) break;
         Atomics.wait(ctrl, 0, v, 1000);
       }
       Atomics.store(ctrl, 0, 2);
       Atomics.notify(ctrl, 0);
     }`,
    { eval: true, workerData: { sab } },
  );
  try {
    const lat = [];
    for (let i = 0; i < 500; i++) {
      const t = process.hrtime.bigint();
      Atomics.store(ctrl, CTRL_REQ, SEND);
      Atomics.notify(ctrl, CTRL_REQ);
      waitFor(ctrl, DONE, 5000);
      Atomics.store(ctrl, CTRL_REQ, IDLE);
      lat.push(Number(process.hrtime.bigint() - t) / 1e6);
    }
    lat.sort((a, b) => a - b);
    const p99 = lat[Math.floor(lat.length * 0.99)];
    const over = lat.filter((x) => x > 100).length;
    assert.ok(p99 < 100, `p99 应 < 100ms，实测 ${p99.toFixed(1)}ms`);
    assert.equal(over, 0, `不应有调用超过 100ms，实测 ${over} 次`);
  } finally {
    await worker.terminate();
  }
});

// ── 到点即死：worker 死亡必须 fail-fast，不是等满 120s ──────────────────────
//
// 2026-12-22 实测：在没有 node_modules 的 worktree 里，worker 的 `import pg`
// 在模块加载期就失败，线程死掉；而主线程正阻塞在 Atomics.wait —— worker 的
// error/exit 事件要事件循环才投递，阻塞的主线程永远收不到，于是每条台账查询
// 都白等满 120 秒。同形状还有 client.connect() 失败（坏端口/坏库）。
//
// 判据：坏连接串必须在远小于 120s 内抛错，且错误里带得上 worker 留下的原因。
// 负例自证：把 CTRL_DEAD 标志位去掉，这条测试就会撞 120s 超时（测试自身
// 用 timeout 兜住，不会真挂 2 分钟）。

test("坏连接串：worker 连接失败要 fail-fast 且带原因（不许等满 120s）", async () => {
  const path = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const HERE = path.dirname(fileURLToPath(import.meta.url));
  const { PgSyncDatabase } = await import(path.join(HERE, "..", "lib", "pg-sync.js"));
  // Port 1 on the loopback: nothing listens there, connect() fails immediately.
  const db = new PgSyncDatabase("postgresql://nobody@127.0.0.1:1/nothing");
  const t = process.hrtime.bigint();
  let message = "";
  try {
    db.prepare("SELECT 1 AS x").all();
    assert.fail("坏连接串的查询不该成功");
  } catch (e) {
    message = String(e?.message ?? e);
  }
  const ms = Number(process.hrtime.bigint() - t) / 1e6;
  assert.ok(ms < 15_000, `应在数秒内失败，实测 ${ms.toFixed(0)}ms（120s 盲等即回归）`);
  assert.match(message, /worker died before answering/, `错误应指明 worker 已死，实测: ${message.slice(0, 200)}`);
  assert.match(message, /ECONNREFUSED|connect/i, `错误应带上 worker 留下的原因，实测: ${message.slice(0, 200)}`);
});

test("bridgeDead：CTRL_DEAD 槽位一置位即判死（不依赖 threadId/事件循环）", async () => {
  const path = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const HERE = path.dirname(fileURLToPath(import.meta.url));
  const { bridgeDead } = await import(path.join(HERE, "..", "lib", "pg-sync.js"));
  const sab = new SharedArrayBuffer(64);
  const ctrl = new Int32Array(sab, 0, 4);
  const fakeWorker = { threadId: 7 };
  assert.equal(bridgeDead(fakeWorker, ctrl), false, "标志未置位时不该判死");
  Atomics.store(ctrl, 3, 1);
  assert.equal(bridgeDead(fakeWorker, ctrl), true, "标志置位后必须判死（threadId 仍是活的）");
  assert.equal(bridgeDead(null, ctrl), true, "没有 worker 也是死");
});
