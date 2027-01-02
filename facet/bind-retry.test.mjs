// facet/bind-retry.test.mjs — 端口交接不能变成崩溃
//
// 线上症状：hostNetwork 单副本 facet 在滚动/回滚交替时，新进程撞 EADDRINUSE 直接崩，
// 被 kubelet 反复重启，对外 502 持续几分钟。这里用真端口复现两种情形：
//   ／占用者在窗口内释放 → 必须最终 listen 成功（不是崩）
//   ／占用者一直不放     → 到 deadline 交给 onFatal，而不是无限挂住
//
// Run: node --test facet/bind-retry.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { listenWithRetry } from "./bind-retry.js";

function listen(server, port, host = "127.0.0.1") {
  return new Promise((resolve) => server.listen(port, host, resolve));
}
const close = (server) => new Promise((resolve) => server.close(resolve));

test("端口被占时先等，占用者释放后照样起来", async () => {
  const squatter = createServer((_req, res) => res.end("squatter"));
  await listen(squatter, 0);
  const port = squatter.address().port;

  const app = createServer((_req, res) => res.end("facet"));
  const logs = [];
  let fatal = null;
  listenWithRetry(app, {
    port,
    host: "127.0.0.1",
    retryMs: 15000,
    intervalMs: 100,
    log: (m) => logs.push(m),
    onFatal: (err) => { fatal = err; },
  });

  await new Promise((r) => setTimeout(r, 400));
  assert.equal(fatal, null, "占用还在时不该放弃");
  assert.ok(logs.some((m) => /EADDRINUSE/.test(m)), "应该记下在等端口");

  await close(squatter); // 模拟旧 pod 释放端口
  const bound = await new Promise((resolve) => {
    const tick = () => {
      const addr = app.address();
      if (addr && typeof addr === "object" && addr.port === port) resolve(addr);
      else setTimeout(tick, 50);
    };
    tick();
  });
  assert.equal(bound.port, port);
  assert.ok(logs.some((m) => /第 \d+ 次尝试时拿到/.test(m)), "应报告重试后拿到端口");
  await close(app);
});

test("端口一直被占：到 deadline 交给 onFatal，不静默挂住", async () => {
  const squatter = createServer((_req, res) => res.end("squatter"));
  await listen(squatter, 0);
  const port = squatter.address().port;

  const app = createServer((_req, res) => res.end("facet"));
  let fatal = null;
  listenWithRetry(app, {
    port,
    host: "127.0.0.1",
    retryMs: 250,
    intervalMs: 50,
    log: () => {},
    onFatal: (err) => { fatal = err; },
  });

  await new Promise((r) => setTimeout(r, 900));
  assert.ok(fatal, "到 deadline 必须给出致命错误");
  assert.equal(fatal.code, "EADDRINUSE");
  await close(squatter);
});

test("端口空闲：一次就拿到，不产生重试日志", async () => {
  const app = createServer((_req, res) => res.end("facet"));
  const logs = [];
  let listened = null;
  listenWithRetry(app, {
    port: 0,
    host: "127.0.0.1",
    retryMs: 5000,
    intervalMs: 100,
    log: (m) => logs.push(m),
    onListening: () => { listened = app.address(); },
  });
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(listened, "应该已经 listen");
  assert.equal(logs.length, 0, `不该有重试日志：${logs.join(" / ")}`);
  await close(app);
});
