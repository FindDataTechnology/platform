// server/routes/product-blueprints —— 产品蓝图故事只读面
// （product-blueprints/mobile-clients.yaml S-mobile-control-plane-read A1）。
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { PRODUCT_BLUEPRINTS_SCHEMA } from "../../lib/product-blueprint-stories.js";
import { registerProductBlueprintRoutes } from "./product-blueprints.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function harness(ctx = {}) {
  const registered = [];
  const app = {
    get: (p, h) => registered.push({ method: "get", path: p, handler: h }),
    post: (p, h) => registered.push({ method: "post", path: p, handler: h }),
    put: (p) => registered.push({ method: "put", path: p }),
    patch: (p) => registered.push({ method: "patch", path: p }),
    delete: (p) => registered.push({ method: "delete", path: p }),
  };
  registerProductBlueprintRoutes({ app, ...ctx });
  const call = async (p, { query = {} } = {}) => {
    const route = registered.find((r) => r.method === "get" && r.path === p);
    if (!route) throw new Error(`没有注册 GET ${p}`);
    let statusCode = 200;
    let body;
    const res = {
      status(code) {
        statusCode = code;
        return this;
      },
      json(payload) {
        body = payload;
        return this;
      },
    };
    await route.handler({ query }, res);
    return { statusCode, body };
  };
  return { call, registered };
}

test("GET /api/product-blueprints：真实仓蓝图能读出故事行与摘要，且只读（只注册了 get）", async () => {
  const { call, registered } = harness({ productBlueprintsRoot: path.join(ROOT, "product-blueprints") });
  assert.deepEqual(
    registered.map((r) => `${r.method} ${r.path}`),
    ["get /api/product-blueprints"],
    "只读面不应注册任何写方法",
  );

  const { statusCode, body } = await call("/api/product-blueprints");
  assert.equal(statusCode, 200);
  assert.equal(body.ok, true);
  assert.equal(body.schema, PRODUCT_BLUEPRINTS_SCHEMA);
  assert.equal(body.absent, false);
  assert.ok(body.blueprints.length >= 1);

  const mobile = body.blueprints.find((b) => b.id === "mobile-clients");
  assert.ok(mobile, "应读到 mobile-clients 蓝图");
  assert.ok(mobile.version >= 5, `mobile-clients 版本应 >= 5，实得 ${mobile.version}`);
  assert.equal(mobile.error, null);
  assert.ok(mobile.storyCount >= 13, `故事应 >= 13，实得 ${mobile.storyCount}`);
  assert.equal(body.stories.filter((s) => s.blueprint === "mobile-clients").length, mobile.storyCount);

  const story = body.stories.find((s) => s.id === "S-mobile-control-plane");
  assert.ok(story, "应读到 S-mobile-control-plane");
  assert.equal(story.status, "ready");
  assert.equal(story.statusDeclared, true);
  assert.ok(story.acceptanceCount >= 3);
  assert.ok(Array.isArray(story.acceptanceIds) && story.acceptanceIds.includes("A1"));

  assert.equal(body.summary.blueprints, body.blueprints.length);
  assert.equal(body.summary.stories, body.stories.length);
  if (mobile.storyCount !== null) {
    const mobileStories = body.stories.filter((s) => s.blueprint === "mobile-clients");
    assert.equal(
      mobileStories.filter((s) => !s.statusDeclared).length,
      0,
      "mobile-clients 的每条故事都必须显式写 status（否则手机端会显示成「未声明」）",
    );
  }
  // 其他蓝图里没写 status 的故事仍要如实出现在 summary.unknown 里，不被抹平。
  assert.equal(body.summary.unknown, body.stories.filter((s) => s.status === "unknown").length);
});

test("?blueprint= 只读一份蓝图", async () => {
  const { call } = harness({ productBlueprintsRoot: path.join(ROOT, "product-blueprints") });
  const { body } = await call("/api/product-blueprints", { query: { blueprint: "mobile-clients" } });
  assert.deepEqual(body.blueprints.map((b) => b.id), ["mobile-clients"]);
  assert.ok(body.stories.every((s) => s.blueprint === "mobile-clients"));
});

test("没有 product-blueprints 目录：200 + absent=true，不是 500、也不是 0 条故事的谎", async () => {
  const { call } = harness({ productBlueprintsRoot: path.join(tmpdir(), "no-product-blueprints-here-xyz") });
  const { statusCode, body } = await call("/api/product-blueprints");
  assert.equal(statusCode, 200);
  assert.equal(body.ok, true);
  assert.equal(body.absent, true);
  assert.deepEqual(body.stories, []);
  assert.deepEqual(body.errors.map((e) => e.code), ["BLUEPRINTS_ROOT_UNREADABLE"]);
});
