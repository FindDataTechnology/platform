// 对外导出面：业务模块与测试都从这里拿，不深层 import 内部文件。
export { createPaymentsService } from "./service.js";
// 5.1/5.2 的迁移面：业务模块只从这里拿 admin 端口，凭据解析留在 fd-payments 内部。
export { createGatewayAdmin, createQuotaGateway, resolveGatewayAdminConfig } from "./gateway-admin.js";
// 5.1/8.3 的钱路：业务模块只经账本端点（/wallet、/debit、/market/settle、/market/refund）。
export { createLedgerClient, resolveLedgerClientConfig, LedgerClientError } from "./ledger-client.js";
// 2.4 的账本内核 + 接线：快照 → 差额 → consume；生产读端走 admin 端口；聚合读面同账同维。
export {
  backfillHealth,
  createUsageBackfill,
  createGatewayUsageReader,
  createUsageFeed,
  costToMinor,
  usageDimension,
  utcDay,
} from "./usage.js";
export { createMemoryStore } from "./store/memory.js";
// 8.1 的生产适配器：驱动注入（pg Pool / client），未连库不产生副作用。
export { createPostgresStore } from "./store/postgres.js";
export { assertStoreShape } from "./store/contract.js";
export { createEpayAdapter, epaySign, epaySignBase } from "./channels/epay.js";
export { createChannels } from "./channels/index.js";
export { createHttpApi } from "./http-api.js";
export { createServer } from "./server.js";
export { computeIdentity } from "./reconcile.js";
export { LEDGER_FIELDS, ORDER_FIELDS, PENDING_QUOTA_FIELDS, PRODUCTION_DDL, WALLET_FIELDS } from "./schema.js";
export { parseUsdToMinor, formatMinor, MINOR_PER_USD } from "./money.js";
export { PaymentsError, ERROR_STATUS } from "./errors.js";
