// ── 请求体读取的收口（fd-payments/src/server.js）────────────────────────────
//
// 两个真实场景：
//   1. 客户端在请求体发送完成前断开（上传中途关页 / 断网）：'end' 永远不会来。
//      若不在这里收口，请求处理的 promise 会永远悬挂，chunks 数组常驻——
//      每一个中断的上传泄漏一份，网关侧「未认证请求就能耗死账本进程」属于
//      同一类事故（2026-12-23 真 TCP 实测的畸形 request-target 已修过一处）。
//   2. 正常读完 body 后 socket 关闭：必须按第一次结果返回，不得被 close 误拒。
//
// Run: node --test fd-payments/test/server-body.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";

import { createServer, readBody } from "../src/server.js";
import { createTestService } from "./support.mjs";

class FakeReq extends EventEmitter {
  constructor({ complete = false } = {}) {
    super();
    this.complete = complete;
  }
}

test("客户端在请求体发送完成前断开 ⇒ readBody 立即拒绝，不悬挂", { timeout: 2000 }, async () => {
  const req = new FakeReq({ complete: false });
  const pending = readBody(req, 1024);
  req.emit("data", Buffer.from('{"partial":'));
  // 连接被对端关掉：'end' 不会再来，只有 'close'。
  req.emit("close");

  await assert.rejects(pending, (error) => {
    assert.equal(error?.code, "invalid-argument");
    assert.match(error.message, /断开/);
    return true;
  });
});

test("正常 body 读完后 close 不会把已成功的结果改判失败", async () => {
  const req = new FakeReq({ complete: false });
  const pending = readBody(req, 1024);
  req.emit("data", Buffer.from('{"a":1}'));
  req.emit("end");
  req.emit("close");
  assert.deepEqual(await pending, { a: 1 });
});

test("超限请求先判 payload-too-large，之后 close 不改判", async () => {
  const req = new FakeReq({ complete: false });
  const pending = readBody(req, 8);
  req.emit("data", Buffer.from('{"aaaaaaaaaaaaaaaa":1}'));
  req.emit("close");
  await assert.rejects(pending, (error) => error?.code === "payload-too-large");
});

test("真实 socket 中途断开：进程仍存活，下一笔请求照常成交", { timeout: 10000 }, async (t) => {
  const { service } = createTestService({});
    const server = createServer({ service, allowUnauthenticated: true, maxBodyBytes: 1024 });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  t.after(() => server.close());

  // 声明 1KB body，只发 6 字节就断开（'end' 永远不会来）。
  const { request } = await import("node:http");
  await new Promise((resolve) => {
    const req = request({ host: "127.0.0.1", port, path: "/wallet/alice", method: "POST", headers: { "content-length": "1024" } });
    req.on("error", () => resolve());
    req.on("response", () => resolve());
    req.write('{"x":');
    setTimeout(() => {
      req.destroy();
      resolve();
    }, 50);
  });

  const health = await fetch(`http://127.0.0.1:${port}/health`);
  assert.equal(health.status, 200, "中断的上传不得影响服务");
  assert.equal((await health.json()).ok, true);
});
