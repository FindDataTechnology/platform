// ── 凭据边界 + 口径不变量（tasks 5.1 / 5.2 / 5.3）─────────────────────────────
//
// 两条静态闸（跑在 `node --test` 里，CI 每次都会过一遍，不靠人肉 grep）：
//
//   1. **凭据边界**：5 个迁移模块的代码行里不得出现 sub2api admin 客户端，
//      也不得出现 admin/mint 凭据 env。全仓（server/ gateway/ agent-runner/
//      lib/ fd-payments/ packages/）import `lib/sub2api-admin.js` 的**只允许**
//      一个文件：fd-payments/src/gateway-admin.js（credential boundary）。
//      scripts/ 与 facet/ 不在本批改动面（scripts 是运维/探针工具），故意不扫。
//      facet-market-boundary 把市场/功能集实现搬进 packages/facet-market/src/
//      （gateway/market.js、gateway/packs.js 只剩 re-export shim）——闸必须跟
//      真身走，只扫 shim 等于闸对着空壳，真身怎么改都绿（2026-12-19 实测）。
//
//   2. **口径不变量**：迁移只换工厂，钱的口径一行不动 —— 市场成交仍是
//      `mkt_<rowId>` 扣 / `mkt_ref_<rowId>` 补、仍是 subtract/add、仍按
//      chargeUsd 结算、余额闸仍是 `balance < charge` 拒；外部回合结算仍是
//      minutes×rate 四舍五入到 4 位、仍拿 usage_id 当幂等键、仍是 subtract。
//      这些字符串就是线上字节的口径，被改掉必须让本测试先红。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

import { createSub2apiClient } from "../../lib/sub2api-admin.js";
import { createGatewayAdmin } from "../src/gateway-admin.js";

const ROOT = path.resolve(import.meta.dirname, "../..");

const MIGRATED_MODULES = [
  "server/turn-pricing.js",
  // 真身（facet-market-boundary 之后的实现所在）；shim 也留着扫，防止 shim 被回填凭据。
  "packages/facet-market/src/market.js",
  "packages/facet-market/src/packs.js",
  "gateway/market.js",
  "gateway/packs.js",
  "gateway/packs-internal-routes.js",
  "agent-runner/manager.js",
];

/** 去掉整行注释（// 与块注释的星号行）——只看代码，注释里提名字不是凭据。 */
function codeLines(source) {
  return source
    .split("\n")
    .filter((line) => {
      const trimmed = line.trim();
      return !(trimmed.startsWith("//") || trimmed.startsWith("/*") || trimmed.startsWith("*") || trimmed.startsWith("*/"));
    })
    .join("\n");
}

function walk(dir, out = []) {
  const absolute = path.join(ROOT, dir);
  for (const name of readdirSync(absolute)) {
    if (name === "node_modules" || name === ".git") continue;
    const relative = path.join(dir, name);
    const stats = statSync(path.join(ROOT, relative));
    if (stats.isDirectory()) walk(relative, out);
    else out.push(relative);
  }
  return out;
}

test("凭据边界：5 个迁移模块不 import admin 客户端、不读 admin/mint 凭据", () => {
  const offenders = [];
  for (const file of MIGRATED_MODULES) {
    const code = codeLines(readFileSync(path.join(ROOT, file), "utf8"));
    if (code.includes("sub2api-admin")) offenders.push(`${file}: import sub2api-admin`);
    if (/\bSUB2API_(ADMIN|MINT)_KEY\b/.test(code)) offenders.push(`${file}: reads admin/mint credential env`);
    if (/\bcreateSub2apiClient\b/.test(code)) offenders.push(`${file}: constructs the admin client directly`);
  }
  assert.deepEqual(offenders, [], "迁移模块必须零 admin 凭据（凭据只在 fd-payments 内部解析）");
});

test("凭据边界：全仓只有 fd-payments/src/gateway-admin.js import admin 客户端", () => {
  const files = ["server", "gateway", "agent-runner", "lib", "fd-payments", "packages"].flatMap((dir) => walk(dir));
  // 测试目录豁免：parity 用例必须直接驱动基线客户端才能证明「换工厂没换协议」。
  const importers = files
    .filter((file) => !file.startsWith("fd-payments/test/"))
    .filter((file) => /from\s+["'][^"']*sub2api-admin\.js["']/.test(readFileSync(path.join(ROOT, file), "utf8")));
  assert.deepEqual(importers, ["fd-payments/src/gateway-admin.js"], `admin 客户端的 importer 只剩凭据边界，实际：${importers.join(", ")}`);
});

test("凭据边界：agent-runner 早已零凭据（第 5 个模块不需要改动）", () => {
  const code = codeLines(readFileSync(path.join(ROOT, "agent-runner/manager.js"), "utf8"));
  assert.equal(/adjustBalance\s*\(/.test(code), false, "runner 不应直接调网关余额调整");
  assert.equal(code.includes("SUB2API_"), false, "runner 不应读任何 SUB2API_* env");
});

test("凭据边界：端口面覆盖 createGatewayAdmin 的每一个方法", () => {
  const legacy = createSub2apiClient({ adminKey: "k" });
  const port = createGatewayAdmin({ adminKey: "k" });
  const missing = Object.keys(legacy).filter((name) => typeof port[name] !== "function");
  assert.deepEqual(missing, [], `端口缺方法：${missing.join(", ")}`);
  for (const extra of ["describe"]) assert.equal(typeof port[extra], "function");
});

test("凭据边界：usage 读面（2.4）走 fd-payments 端口，不自己贴 admin 键", () => {
  // 这个模块曾经用 SUB2API_ADMIN_KEY 自己拼 x-api-key 打 admin usage 门。
  // 2.4 之后 admin 门只经 fd-payments 的端口（readUsageRows）；用户门
  // （LLM_BASE_URL + LLM_API_KEY）仍是它自己的 fallback，不属 admin 凭据。
  const code = codeLines(readFileSync(path.join(ROOT, "server/sub2api-usage.js"), "utf8"));
  assert.equal(code.includes('"x-api-key"'), false, "usage 读面不得自己附 admin 凭据");
  assert.match(code, /from\s+["'][^"']*fd-payments\/src\/index\.js["']/, "usage 读面必须从 fd-payments 拿端口");
  assert.match(code, /\.readUsageRows\s*\(/, "admin 门必须走端口的行读，而不是自建 HTTP 请求");
});

test("口径不变量：市场成交的钱路只对账本端点（不直调网关）", () => {
  // facet-market-boundary 把实现搬进了 packages/facet-market/src/market.js，
  // gateway/market.js 只剩 re-export shim —— 口径闸跟着读真身。
  const source = readFileSync(path.join(ROOT, "packages/facet-market/src/market.js"), "utf8");
  const pins = [
    // 结算/拒付都经账本端点，同一成交记（settleId = 成交行 id）
    "settleMarket({",
    "refundMarket({",
    "settleId: row.id",
    "settleId: original.id",
    // 金额口径：USD 字面量 → 整数分；抵扣额随行入账
    "price: toMinor(row.priceUsd)",
    "shareRate: row.shareRate",
    "creditUsed: toMinor(row.creditUsd)",
    "supplier: row.vendorSlug ? `vendor:",
    // 余额闸与拒绝形状（402 + 差额）不改
    "payments().wallet(user.email)",
    "if (balance < charge)",
    "shortfallUsd: round2(charge - balance)",
  ];
  const absent = pins.filter((pin) => !source.includes(pin));
  assert.deepEqual(absent, [], `市场资金口径被改动：${absent.join(" | ")}`);
  // 反向断言：模块自己不再调网关余额、不再持网关 admin 端口
  for (const banned of ["adjustBalance", 'operation: "subtract"', 'operation: "add"', "createGatewayAdmin", "readUser("]) {
    assert.equal(source.includes(banned), false, `市场模块不得再出现「${banned}」——钱路只走账本端点`);
  }
});

test("口径不变量：外部回合结算（host-settle）的金额与幂等键逐条未动", () => {
  const source = readFileSync(path.join(ROOT, "gateway/packs-internal-routes.js"), "utf8");
  const pins = [
    "const amount = Number((minutes * rate).toFixed(4));",
    "idempotencyKey: usage_id",
    "owner: key.deployer",
    "payments.debit({",
    "if (registry.hostSettlement(usage_id))",
  ];
  const absent = pins.filter((pin) => !source.includes(pin));
  assert.deepEqual(absent, [], `外部回合结算口径被改动：${absent.join(" | ")}`);
  for (const banned of ["adjustBalance", 'operation: "subtract"', "createGatewayAdmin", "findUserByKey"]) {
    assert.equal(source.includes(banned), false, `host-settle 不得再出现「${banned}」——结算只走账本端点`);
  }
});

test("模块只见账本：server/ gateway/ lib/ packages/ 零 adjustBalance（除网关客户端本体）", () => {
  // packages/ 同样是生产模块（facet-market 真身在 packages/facet-market/src/）；
  // 只扫 gateway/ 会把 shim 当被测件，真身直调网关时闸不响。
  const files = ["server", "gateway", "lib", "packages"].flatMap((dir) => walk(dir));
  const offenders = [];
  for (const file of files) {
    if (file === "lib/sub2api-admin.js") continue; // 网关客户端本体，凭据边界内
    const code = codeLines(readFileSync(path.join(ROOT, file), "utf8"));
    if (/\badjustBalance\s*\(/.test(code)) offenders.push(file);
  }
  assert.deepEqual(offenders, [], `模块直调网关余额调整（R6S1）：${offenders.join(", ")}`);
});
