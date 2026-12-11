// ── gateway admin 端口 parity（tasks 5.2 / 5.3）───────────────────────────────
//
// 迁移的验收不是「看起来一样」。这里用**同一份假 fetch** 同时驱动
//   legacy: lib/sub2api-admin.js#createSub2apiClient（基线实现）
//   port:   fd-payments/src/gateway-admin.js#createGatewayAdmin（迁移后模块拿到的）
// 逐操作比较「线上请求」与「返回值/异常」。两侧全等 ⇒ 换工厂没有改协议，
// 5 个模块原有的口径（金额、operation、幂等键、x-api-key）原样落到线上。
//
// 为什么这是 5.3「语义不变」的证据：模块只改了工厂，端口又与原客户端同请求
// 同响应，所以 market 的 `mkt_<rowId>` 扣款 / host-settle 的 `usage_id` 扣款 /
// turn-pricing 的定价读——三条口径的线上字节都未变。
import { test } from "node:test";
import assert from "node:assert/strict";

import { createSub2apiClient } from "../../lib/sub2api-admin.js";
import { createGatewayAdmin, createQuotaGateway, resolveGatewayAdminConfig } from "../src/gateway-admin.js";

const BASE = "https://gw.example.test";
const ADMIN_KEY = "admin-key-1";

const json = (body, { ok = true, status = 200 } = {}) => ({ ok, status, json: async () => body });

function recorder(responder) {
  const calls = [];
  const fetchImpl = async (path, init = {}) => {
    calls.push({
      path,
      method: init.method ?? "GET",
      headers: { ...(init.headers ?? {}) },
      body: init.body ?? null,
    });
    return responder(path, init);
  };
  return { calls, fetchImpl };
}

async function outcome(fn) {
  try {
    return { ok: true, value: await fn() };
  } catch (error) {
    return { ok: false, message: error.message, status: error.status ?? null, code: error.code ?? null };
  }
}

async function parity(name, responder, run) {
  const legacyWire = recorder(responder);
  const portWire = recorder(responder);
  const legacy = createSub2apiClient({ baseUrl: BASE, adminKey: ADMIN_KEY, fetchImpl: legacyWire.fetchImpl });
  const port = createGatewayAdmin({ baseUrl: BASE, adminKey: ADMIN_KEY, fetchImpl: portWire.fetchImpl });

  const left = await outcome(() => run(legacy));
  const right = await outcome(() => run(port));

  assert.deepEqual(right, left, `${name}: 返回值/异常必须逐字段一致`);
  assert.deepEqual(portWire.calls, legacyWire.calls, `${name}: 线上请求必须逐字段一致`);
  assert.ok(legacyWire.calls.length > 0, `${name}: 必须真的打到线（空跑不算证据）`);
  return { left, calls: legacyWire.calls };
}

/** 覆盖端口全部方法的假上游（响应形状照 lib/sub2api-admin.js 的注释）。 */
function gatewayResponder(path, init) {
  const method = init.method ?? "GET";
  if (path === "/api/v1/admin/users?page=1&page_size=1") return json({ code: 0, data: { items: [] } });
  if (path.startsWith("/api/v1/admin/users?search=")) {
    const value = decodeURIComponent(path.split("search=")[1].split("&")[0]);
    if (value === "ambig") return json({ code: 0, data: { items: [{ id: 7, email: "a@b.test" }, { id: 8, email: "c@d.test" }] } });
    if (value === "missing") return json({ code: 0, data: { items: [] } });
    return json({ code: 0, data: { items: [{ id: 7, email: "a@b.test" }] } });
  }
  if (path === "/api/v1/admin/users/7") {
    return json({ code: 0, data: { id: 7, balance: "12.34", status: "active", email: "a@b.test" } });
  }
  if (path.startsWith("/api/v1/admin/channels/model-pricing?model=")) {
    const model = decodeURIComponent(path.split("model=")[1]);
    if (model === "unpriced") return json({ code: 0, data: { found: false } });
    return json({
      code: 0,
      data: {
        found: true,
        input_price: 0.000001,
        output_price: 0.000002,
        cache_write_price: null,
        cache_read_price: 0.0000001,
        reasoning_effort_multipliers: { high: 1.5 },
      },
    });
  }
  if (path === "/api/v1/admin/groups") {
    return json({ code: 0, data: [{ id: 3, name: "g", rate_multiplier: 1.5 }] });
  }
  if (path === "/api/v1/admin/dashboard/users-usage" && method === "POST") {
    return json({ code: 0, data: { stats: { 7: { user_id: 7, today_actual_cost: 1.23, total_actual_cost: 9.9 } } } });
  }
  if (path === "/api/v1/admin/users/7/balance" && method === "POST") {
    return json({ code: 0, data: { balance: "11.34", operation: "subtract" } });
  }
  if (path === "/v1/models") {
    return json({ object: "list", data: [{ id: "m-1" }, { id: "m-1" }, { id: "m-2" }] });
  }
  if (path === "/api/v1/admin/users/7/api-keys" && method === "POST") {
    return json({ code: 0, data: { id: 9, name: "n", key: "sk-minted" } });
  }
  if (path === "/api/v1/admin/api-keys/9" && method === "DELETE") return json({ code: 0, data: { ok: true } });
  return json({ code: 4, message: `unexpected ${method} ${path}` }, { ok: false, status: 500 });
}

const CASES = [
  ["readUser", (admin) => admin.readUser(7)],
  ["readModelPricing(found)", (admin) => admin.readModelPricing("m-1")],
  ["readModelPricing(absent)", (admin) => admin.readModelPricing("unpriced")],
  ["listGroups", (admin) => admin.listGroups()],
  ["readUserUsageToday", (admin) => admin.readUserUsageToday(7)],
  ["findUserByEmail", (admin) => admin.findUserByEmail("a@b.test")],
  ["findUserByEmail(missing)", (admin) => admin.findUserByEmail("missing")],
  ["findUserByKey(one)", (admin) => admin.findUserByKey("sk-abc")],
  ["findUserByKey(ambiguous)", (admin) => admin.findUserByKey("ambig")],
  [
    "adjustBalance(subtract+幂等键)",
    (admin) => admin.adjustBalance({ userId: 7, amountUsd: "1.00", operation: "subtract", idempotencyKey: "mkt_mp_1" }),
  ],
  ["adjustBalance(add, 默认 operation)", (admin) => admin.adjustBalance({ userId: 7, amountUsd: 2.5 })],
  ["listKeyModels", (admin) => admin.listKeyModels("sk-abc")],
  ["probeKeyLiveness", (admin) => admin.probeKeyLiveness("sk-abc")],
  ["createUserApiKey", (admin) => admin.createUserApiKey({ userId: 7, name: "n", groupId: 3 })],
  ["deleteUserApiKey", (admin) => admin.deleteUserApiKey(9)],
  ["selfCheck", (admin) => admin.selfCheck()],
];

for (const [name, run] of CASES) {
  test(`parity: ${name}`, async () => {
    await parity(name, gatewayResponder, run);
  });
}

test("parity: 上游 code≠0 → 两侧同 message/status（error envelope 不走样）", async () => {
  const responder = () => json({ code: 11, message: "budget exhausted" });
  const { left } = await parity("upstream-code", responder, (admin) => admin.readUser(7));
  assert.equal(left.ok, false);
  assert.equal(left.status, 502);
  assert.equal(left.message, "budget exhausted");
});

test("parity: 非 JSON 错误体 → 两侧同 fallback message", async () => {
  const responder = () => ({
    ok: false,
    status: 503,
    json: async () => {
      throw new Error("not json");
    },
  });
  const { left } = await parity("non-json", responder, (admin) => admin.readUser(7));
  assert.equal(left.status, 503);
  assert.match(left.message, /sub2api GET \/api\/v1\/admin\/users\/7 failed \(503\)/);
});

test("mint 凭据：mint/cleanup 用窄键，其余读走完整 admin 键", async () => {
  const wire = recorder(gatewayResponder);
  const port = createGatewayAdmin({ baseUrl: BASE, adminKey: ADMIN_KEY, mintKey: "mint-key-1", fetchImpl: wire.fetchImpl });
  await port.createUserApiKey({ userId: 7, name: "n" });
  await port.deleteUserApiKey(9);
  await port.readUser(7);
  assert.deepEqual(
    wire.calls.map((call) => call.headers["x-api-key"]),
    ["mint-key-1", "mint-key-1", ADMIN_KEY],
  );
});

test("无 mint 键：mint 与读取同用一把 admin 键（与 legacy 一致）", async () => {
  const wire = recorder(gatewayResponder);
  const port = createGatewayAdmin({ baseUrl: BASE, adminKey: ADMIN_KEY, mintKey: "", fetchImpl: wire.fetchImpl });
  await port.createUserApiKey({ userId: 7, name: "n" });
  assert.equal(wire.calls[0].headers["x-api-key"], ADMIN_KEY);
});

test("degraded：无 admin 键两侧一致，selfCheck 给同一条原因", async () => {
  const legacy = createSub2apiClient({ baseUrl: BASE, adminKey: "" });
  const port = createGatewayAdmin({ baseUrl: BASE, adminKey: "" });
  assert.equal(port.degraded(), legacy.degraded());
  assert.deepEqual(await port.selfCheck(), await legacy.selfCheck());
  assert.equal(port.describe().configured, false);
});

test("配置解析：env 兜底、显式 config 优先、describe 不回显密钥", () => {
  const env = { SUB2API_BASE_URL: "https://env.test", SUB2API_ADMIN_KEY: "env-key", SUB2API_MINT_KEY: "env-mint" };
  assert.deepEqual(resolveGatewayAdminConfig(null, { env }), {
    baseUrl: "https://env.test",
    adminKey: "env-key",
    mintKey: "env-mint",
    fetchImpl: null,
  });

  const fetchImpl = () => {};
  const explicit = resolveGatewayAdminConfig({ baseUrl: "https://cfg.test", adminKey: "cfg-key", fetchImpl }, { env });
  assert.equal(explicit.baseUrl, "https://cfg.test");
  assert.equal(explicit.adminKey, "cfg-key");
  assert.equal(explicit.mintKey, "env-mint"); // 未显式给的字段才回落 env
  assert.equal(explicit.fetchImpl, fetchImpl);

  const port = createGatewayAdmin({ baseUrl: BASE, adminKey: "secret-admin", mintKey: "secret-mint" });
  const described = JSON.stringify(port.describe());
  assert.equal(described.includes("secret-admin"), false, "describe 不得回显 admin 键");
  assert.equal(described.includes("secret-mint"), false, "describe 不得回显 mint 键");
  assert.equal(port.describe().mintKeyConfigured, true);
});

test("额度桥适配：只转发 adjustBalance；坏端口明确拒绝", async () => {
  const seen = [];
  const quota = createQuotaGateway({
    async adjustBalance(args) {
      seen.push(args);
      return { ok: true };
    },
  });
  await quota.adjustBalance({ userId: 7, amountUsd: "1.00", operation: "add", idempotencyKey: "push:k" });
  assert.deepEqual(seen, [{ userId: 7, amountUsd: "1.00", operation: "add", idempotencyKey: "push:k" }]);
  assert.deepEqual(Object.keys(quota), ["adjustBalance"]);
  assert.throws(
    () => createQuotaGateway(null),
    (error) => error.code === "gateway-misconfigured",
  );
});
