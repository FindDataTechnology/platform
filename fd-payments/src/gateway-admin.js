// ── 网关 admin 端口：sub2api admin 凭据的唯一归属地（tasks 5.2）───────────────
//
// 这个文件是 **credential boundary**。`SUB2API_ADMIN_KEY` / `SUB2API_MINT_KEY` /
// `SUB2API_BASE_URL` 的解析只发生在这里；业务模块（server/turn-pricing.js、
// gateway/market.js、gateway/packs.js、gateway/packs-internal-routes.js、
// agent-runner/manager.js）从 fd-payments 取这个端口，不再 import
// lib/sub2api-admin.js，也不读凭据 env。
//
// 迁移纪律（tasks 5.3「语义不变」）：端口上的每个方法与 `createSub2apiClient`
// 的同名方法**逐字段等价**——路径、请求体、`x-api-key`、幂等键、错误形状一律
// 不改，迁移只是「换工厂」。等价性由 test/gateway-admin.test.mjs 的 parity 用例
// 用同一份假 fetch 同时驱动两个客户端钉住（同一请求、同一响应、同一异常）。
//
// 边界诚实声明：在 fd-payments 独立部署（tasks 8.4）之前，这是**代码级**边界，
// 不是进程/网络边界——凭据仍来自同一进程的 env。真正的隔离随抽仓/独立部署落地；
// 在那之前，「模块侧零 admin 凭据」的含义是：模块代码不持有、不解析、不传递它。
import { paymentsError } from "./errors.js";
import { createSub2apiClient } from "../../lib/sub2api-admin.js";
import { normalizeGatewayUserId } from "./store/posting.js";

const DEFAULT_BASE = "http://127.0.0.1:32080";

/**
 * 解析 admin 端口配置。**唯一**读 SUB2API_* 的地方。
 * 显式传入的 config 优先（测试注入的 baseUrl / adminKey / mintKey / fetchImpl），
 * 缺省回落 env——与 lib/sub2api-admin.js 的默认参数逐条对齐（它是基线实现）。
 */
export function resolveGatewayAdminConfig(config = null, { env = process.env } = {}) {
  const given = config && typeof config === "object" ? config : {};
  return {
    baseUrl: given.baseUrl ?? env.SUB2API_BASE_URL ?? DEFAULT_BASE,
    adminKey: given.adminKey ?? env.SUB2API_ADMIN_KEY ?? "",
    mintKey: given.mintKey ?? env.SUB2API_MINT_KEY ?? "",
    fetchImpl: given.fetchImpl ?? null,
  };
}

/**
 * 建 admin 端口。config 为空 ⇒ 全部从 env 解析（业务模块默认走这条）。
 * `mintKey` 只用于 `createUserApiKey` / `deleteUserApiKey`（scoped mint
 * credential，与 gateway/packs.js 原先的覆盖块同一分工），其余读/写走完整 admin key。
 */
export function createGatewayAdmin(config = null, { env = process.env } = {}) {
  const resolved = resolveGatewayAdminConfig(config, { env });
  const client = createSub2apiClient({
    baseUrl: resolved.baseUrl,
    adminKey: resolved.adminKey,
    fetchImpl: resolved.fetchImpl,
  });
  const mint = resolved.mintKey
    ? createSub2apiClient({ baseUrl: resolved.baseUrl, adminKey: resolved.mintKey, fetchImpl: resolved.fetchImpl })
    : client;

  return {
    degraded: () => client.degraded(),

    // 只报「配没配」，永不回显密钥材料。baseUrl 不是秘密（错误信息里本就有）。
    describe: () => ({
      configured: !client.degraded(),
      baseUrl: resolved.baseUrl,
      mintKeyConfigured: Boolean(resolved.mintKey),
    }),

    selfCheck: () => client.selfCheck(),
    findUserByEmail: (email) => client.findUserByEmail(email),
    findUserByKey: (key) => client.findUserByKey(key),
    probeKeyLiveness: (key) => client.probeKeyLiveness(key),
    listKeyModels: (key) => client.listKeyModels(key),
    readUser: (userId) => client.readUser(normalizeGatewayUserId(userId, "userId")),
    readModelPricing: (model) => client.readModelPricing(model),
    listGroups: () => client.listGroups(),
    readDashboardStats: (args) => client.readDashboardStats(args),
    readOpsOverview: (args) => client.readOpsOverview(args),
    listAccounts: (args) => client.listAccounts(args),
    listGroupsOverview: (args) => client.listGroupsOverview(args),
    readUserUsageToday: (userId) => client.readUserUsageToday(normalizeGatewayUserId(userId, "userId")),
    readUsageRows: (args) => client.readUsageRows(args),
    adjustBalance: (args) => client.adjustBalance({ ...args, userId: normalizeGatewayUserId(args?.userId, "userId") }),
    createUserApiKey: (args) => mint.createUserApiKey(args),
    deleteUserApiKey: (id) => mint.deleteUserApiKey(id),
  };
}

/**
 * 额度桥的生产适配（design D3）：`createQuotaBridge({ gateway: createQuotaGateway(admin) })`。
 * 桥只认 `adjustBalance({userId, amountUsd, operation, idempotencyKey})` 这一个动作，
 * 适配层刻意只有一行——多一层语义就多一处口径漂移。
 */
export function createQuotaGateway(admin) {
  if (!admin || typeof admin.adjustBalance !== "function") {
    throw paymentsError("gateway-misconfigured", "createQuotaGateway 需要 gateway admin 端口（含 adjustBalance）");
  }
  return { adjustBalance: (args) => admin.adjustBalance(args) };
}
