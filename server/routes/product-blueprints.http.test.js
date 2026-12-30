// server/routes/product-blueprints —— 真实 HTTP 上的一次端到端（不是假 res 对象）。
//
// 为什么单独一条：手机控制面的「蓝图故事」格读到的是这条面的真实响应字节。
// harness 里直接调 handler 能证明映射对，但证明不了 express 挂上后路径、查询参数、
// 序列化都通。这里起一个真的 http 服务、真的发请求、真的解析 JSON。
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { PRODUCT_BLUEPRINTS_SCHEMA } from "../../lib/product-blueprint-stories.js";
import { registerProductBlueprintRoutes } from "./product-blueprints.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

async function withServer(run) {
  const app = express();
  registerProductBlueprintRoutes({ app, productBlueprintsRoot: path.join(ROOT, "product-blueprints") });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    return await run(base);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("GET /api/product-blueprints over real HTTP：200 + 故事行 + 摘要", async () => {
  await withServer(async (base) => {
    const res = await fetch(`${base}/api/product-blueprints?blueprint=mobile-clients`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.schema, PRODUCT_BLUEPRINTS_SCHEMA);
    assert.equal(body.absent, false);
    assert.deepEqual(body.blueprints.map((b) => b.id), ["mobile-clients"]);
    assert.ok(body.stories.length >= 13);
    assert.ok(body.summary.stories === body.stories.length);
    const fleet = body.stories.find((s) => s.id === "S-mobile-fleet-status");
    assert.ok(fleet, "手机端应能读到 S-mobile-fleet-status");
    assert.equal(typeof fleet.status, "string");
    assert.ok(fleet.acceptanceCount >= 1);
  });
});
