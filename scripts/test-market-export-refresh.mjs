// market-export-refresh: 跨进程写入的唯一显式出口。
//
// 这条端点是「发布只有一个出口」的另一半：本进程内的发布由 registry 的
// onPublished 广播，跨进程（ops 脚本 / kubectl exec）只能写完敲门。
// 安全姿态是本测试的主要断言对象——默认关闭，不配 token 就不能被匿名触发。
import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import express from "express";

const { registerMarketExportRefreshRoute, MARKET_EXPORT_REFRESH_PATH, MARKET_EXPORT_REFRESH_HEADER } = await import(
  "../facet/market-export-refresh.js"
);

async function withApp(env, trigger) {
  const app = express();
  registerMarketExportRefreshRoute(app, { trigger, env });
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const call = (opts = {}) =>
    fetch(`http://127.0.0.1:${port}${MARKET_EXPORT_REFRESH_PATH}`, {
      method: "POST",
      headers: opts.token ? { [MARKET_EXPORT_REFRESH_HEADER]: opts.token } : {},
    });
  return { call, close: () => new Promise((r) => server.close(r)) };
}

test("没配 token：端点关闭，403 endpoint_closed，绝不触发导出", async () => {
  const seen = [];
  const { call, close } = await withApp({}, (opts) => seen.push(opts));
  try {
    const res = await call({ token: "anything" });
    assert.equal(res.status, 403);
    assert.equal((await res.json()).reason, "endpoint_closed");
    assert.deepEqual(seen, []);
  } finally {
    await close();
  }
});

test("配了 token：错 token 403 invalid_token，不触发", async () => {
  const seen = [];
  const { call, close } = await withApp({ FACET_INTERNAL_TOKEN: "s3cret" }, (opts) => seen.push(opts));
  try {
    const res = await call({ token: "wrong" });
    assert.equal(res.status, 403);
    assert.equal((await res.json()).reason, "invalid_token");
    assert.deepEqual(seen, []);
  } finally {
    await close();
  }
});

test("正确 token：202，且是一次 immediate 导出（不去抖）", async () => {
  const seen = [];
  const { call, close } = await withApp({ FACET_INTERNAL_TOKEN: "s3cret" }, (opts) => {
    seen.push(opts);
    return { mode: opts?.immediate ? "immediate" : "debounced", reason: opts?.reason ?? "" };
  });
  try {
    const res = await call({ token: "s3cret" });
    assert.equal(res.status, 202);
    const body = await res.json();
    assert.equal(body.accepted, true);
    assert.equal(body.mode, "immediate");
    assert.deepEqual(seen, [{ immediate: true, reason: "manual" }]);
  } finally {
    await close();
  }
});
