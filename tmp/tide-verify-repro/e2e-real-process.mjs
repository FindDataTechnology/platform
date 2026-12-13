// 验证岗核心流程 e2e（真进程 + 真 TCP）：
//   充值下单 → epay 真签名回调 → 钱包入账 → 额度桥 add 只推一次
//   → 消费扣减 → 市场成交三方守恒 → 三个 owner 对账核平
//   → 回调重放不双记 / 金额不符 409 不入账 / 桥失败挂账并重试补齐
//
// Run: node tmp/tide-verify-repro/e2e-real-process.mjs
// 退出码 0 = 全链通过；非 0 = 打印失败断言（可复跑）。
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { epaySign } from "../../fd-payments/src/channels/epay.js";

const root = new URL("../..", import.meta.url).pathname;
const port = 18737;
const base = `http://127.0.0.1:${port}`;
const workDir = path.join(root, "tmp/tide-verify-repro/.e2e");
const sink = path.join(workDir, "gateway-pushes.jsonl");
const downFlag = path.join(workDir, "gateway.down");
rmSync(workDir, { recursive: true, force: true });
mkdirSync(workDir, { recursive: true });
writeFileSync(sink, "");

const EPAY = { pid: "1001", key: "merchant-secret" };
const notify = ({ outTradeNo, money = "100.00", tradeStatus = "TRADE_SUCCESS" }) => {
  const params = {
    pid: EPAY.pid,
    trade_no: `TRADE-${outTradeNo}`,
    out_trade_no: outTradeNo,
    type: "alipay",
    name: "账户充值",
    money,
    trade_status: tradeStatus,
    sign_type: "MD5",
  };
  params.sign = epaySign(params, EPAY.key);
  return params;
};

const pushes = () =>
  readFileSync(sink, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));

const call = async (method, pathname, body) => {
  const res = await fetch(`${base}${pathname}`, {
    method,
    headers: body === undefined ? { connection: "close" } : { "content-type": "application/json", connection: "close" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* text/plain callback ack */ }
  return { status: res.status, text, body: json };
};

const evidence = [];
const step = async (id, method, pathname, body, fn) => {
  const res = await call(method, pathname, body);
  evidence.push({ id, request: `${method} ${pathname}`, status: res.status, response: res.body ?? res.text });
  if (fn) await fn(res);
  console.log(`✔ ${id} — ${method} ${pathname} → ${res.status}`);
  return res;
};

const child = spawn(process.execPath, ["tmp/tide-verify-repro/boot-payments-server.mjs"], {
  cwd: root,
  env: { ...process.env, PORT: String(port), GATEWAY_SINK: sink, GATEWAY_DOWN_FLAG: downFlag },
  stdio: ["ignore", "pipe", "pipe"],
});
let bootLog = "";
child.stdout.on("data", (d) => { bootLog += d; });
child.stderr.on("data", (d) => { bootLog += d; });

const shutdown = () => { try { child.kill("SIGKILL"); } catch { /* already gone */ } };
process.on("exit", shutdown);

const waitForHealth = async () => {
  for (let i = 0; i < 100; i += 1) {
    try {
      const res = await fetch(`${base}/health`, { headers: { connection: "close" } });
      if (res.ok) return;
    } catch { /* not listening yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`service never became healthy; boot log: ${bootLog}`);
};

try {
  await waitForHealth();
  console.log(`[boot] child pid=${child.pid} listening on ${base}`);
  console.log(`[boot] log: ${bootLog.trim()}`);

  // ── 1. 充值：下单意图 → 真签名回调 ─────────────────────────────────────
  const intent = await step("E1 下单意图", "POST", "/topup/intent", {
    owner: "alice", amount: 10000, channel: "epay", intentKey: "e2e-topup-1", gatewayUserId: 42,
  }, (res) => {
    assert.equal(res.status, 201, `intent: ${JSON.stringify(res.body)}`);
    assert.ok(res.body.body?.order?.id ?? res.body.order?.id, "intent body must carry order.id");
  });
  const orderId = intent.body.order.id;

  await step("E2 渠道回调（真 MD5 签名）", "POST", "/channels/epay/notify", notify({ outTradeNo: orderId }), (res) => {
    assert.equal(res.status, 200);
    assert.equal(res.text, "success");
  });

  await step("E3 钱包余额 + 额度桥已同步", "GET", "/wallet/alice", undefined, (res) => {
    assert.equal(res.body.balance, 10000, `balance ${res.body.balance}`);
    assert.equal(res.body.quota.pending, 0, "quota.pending must be 0");
    assert.equal(res.body.available, 10000, "available must equal balance");
  });

  // 网关推送：只有一次 add，载荷只有四个字段（R1S2 的真实进程判点）
  const firstPush = pushes();
  assert.equal(firstPush.length, 1, `gateway pushes ${firstPush.length}`);
  assert.deepEqual(Object.keys(firstPush[0]).filter((k) => k !== "at").sort(), ["amountUsd", "idempotencyKey", "operation", "userId"]);
  assert.equal(firstPush[0].operation, "add");
  assert.equal(firstPush[0].amountUsd, "100.00");
  assert.equal(firstPush[0].userId, 42);
  console.log(`✔ E4 网关只被推一次 add 100.00 userId=42（sink=${sink}）`);

  // ── 2. 消费扣减 + 市场成交（三方守恒） ─────────────────────────────────
  await step("E5 业务扣减 /debit", "POST", "/debit", {
    owner: "alice", amount: 2000, dimension: "pack:p1", idempotencyKey: "e2e-debit-1",
  }, (res) => {
    assert.equal(res.status, 200, JSON.stringify(res.body));
  });

  await step("E6 市场成交 /market/settle（买家扣/平台抽/供应商挂）", "POST", "/market/settle", {
    settleId: "E2E-M1", buyer: "alice", price: 3000, shareRate: 0.3, supplier: "acme",
  }, (res) => {
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.conserved, true, "conservation must hold");
    assert.equal(res.body.platformCut + res.body.supplierShare, 3000, "platform + supplier must equal price");
  });

  await step("E7 三个 owner 对账核平", "GET", "/reconcile/alice", undefined, async (res) => {
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.ok, true);
    for (const owner of ["acme", "platform"]) {
      const r = await call("GET", `/reconcile/${owner}`);
      evidence.push({ id: `E7 reconcile ${owner}`, request: `GET /reconcile/${owner}`, status: r.status, response: r.body });
      assert.equal(r.body.ok, true, `${owner} reconcile: ${JSON.stringify(r.body)}`);
    }
  });

  await step("E8 退款反向冲减 /refund（网关 subtract）", "POST", "/refund", {
    owner: "alice", amount: 500, idempotencyKey: "e2e-refund-1", gatewayUserId: 42,
  }, (res) => {
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const last = pushes().at(-1);
    assert.equal(last.operation, "subtract");
    assert.equal(last.amountUsd, "5.00");
  });

  // ── 3. 三条负例 ─────────────────────────────────────────────────────────
  const beforeReplay = (await call("GET", "/wallet/alice")).body.balance;
  const ack = await call("POST", "/channels/epay/notify", notify({ outTradeNo: orderId }));
  const bck = await call("POST", "/channels/epay/notify", notify({ outTradeNo: orderId }));
  const afterReplay = (await call("GET", "/wallet/alice")).body.balance;
  evidence.push({ id: "E9 回调重放", status: [ack.status, bck.status], balance: [beforeReplay, afterReplay] });
  assert.deepEqual([ack.status, bck.status], [200, 200]);
  assert.equal(beforeReplay, afterReplay, "replay must not double-credit");
  console.log(`✔ E9 回调重放 ×2 → 余额不变 ${afterReplay}`);

  const badIntent = await call("POST", "/topup/intent", {
    owner: "bob", amount: 1000, channel: "epay", intentKey: "e2e-topup-2", gatewayUserId: 7,
  });
  const badCb = await call("POST", "/channels/epay/notify", notify({ outTradeNo: badIntent.body.order.id, money: "9.99" }));
  const bobWallet = await call("GET", "/wallet/bob");
  evidence.push({ id: "E10 金额不符", status: badCb.status, body: badCb.body, bobBalance: bobWallet.body.balance });
  assert.equal(badCb.status, 409, `amount mismatch must be 409, got ${badCb.status}: ${JSON.stringify(badCb.body)}`);
  assert.equal(badCb.body.acknowledge, false);
  assert.equal(bobWallet.body.balance, 0, "mismatched callback must not credit");
  console.log(`✔ E10 金额不符 → 409 acknowledge=false，bob 余额 ${bobWallet.body.balance}`);

  // ── 4. 额度桥失败 → 挂账 → 重试补齐 ────────────────────────────────────
  writeFileSync(downFlag, "down");
  const downIntent = await call("POST", "/topup/intent", {
    owner: "carol", amount: 2000, channel: "epay", intentKey: "e2e-topup-3", gatewayUserId: 43,
  });
  await call("POST", "/channels/epay/notify", notify({ outTradeNo: downIntent.body.order.id, money: "20.00" }));
  const parked = await call("GET", "/wallet/carol");
  evidence.push({ id: "E11 桥失败挂账", wallet: parked.body });
  assert.equal(parked.body.balance, 2000, "wallet must still credit while gateway is down");
  assert.equal(parked.body.quota.pending, 1, "failed push must be parked");
  assert.ok(parked.body.available < 2000, "available must not pretend the quota arrived");
  await step("E12 对账在挂账下仍核平", "GET", "/reconcile/carol", undefined, (res) => {
    assert.equal(res.body.ok, true, JSON.stringify(res.body));
  });
  rmSync(downFlag, { force: true });
  const pushCountBefore = pushes().length;
  await step("E13 重试补齐 /quota/retry/carol", "POST", "/quota/retry/carol", undefined, (res) => {
    assert.equal(res.body.synced, 1, JSON.stringify(res.body));
  });
  const healed = await call("GET", "/wallet/carol");
  evidence.push({ id: "E13 重试后钱包", wallet: healed.body });
  assert.equal(healed.body.quota.pending, 0);
  assert.equal(healed.body.balance, 2000, "balance must not change on retry");
  assert.equal(pushes().length, pushCountBefore + 1, "retry must push exactly once");
  console.log(`✔ E11-E13 桥失败 → pending=1 → 重试 synced=1 → pending=0，余额仍 2000`);

  // ── 5. 探针面如实：usage 未接线 ─────────────────────────────────────────
  await step("E14 usage 排水探针如实（未接线不假绿）", "GET", "/usage/drain", undefined, (res) => {
    assert.equal(res.body.ok, false);
    assert.ok(/usage-not-wired|drain-not-started/.test(String(res.body.reason)), JSON.stringify(res.body));
  });

  const final = await call("GET", "/wallet/alice");
  console.log(`\n[final] alice wallet: ${JSON.stringify(final.body)}`);
  writeFileSync(path.join(workDir, "evidence.json"), `${JSON.stringify(evidence, null, 2)}\n`);
  console.log(`[evidence] ${path.join(workDir, "evidence.json")} (${evidence.length} steps)`);
  console.log("\nALL E2E STEPS PASSED (real process + real TCP)");
} catch (error) {
  console.error(`\nE2E FAILED: ${error?.message ?? error}`);
  console.error(`boot log: ${bootLog.trim() || "(empty)"}`);
  process.exit(1);
} finally {
  shutdown();
}
