// 对外导出面：业务模块与测试都从这里拿，不深层 import 内部文件。
export { createPaymentsService } from "./service.js";
export { createMemoryStore } from "./store/memory.js";
export { assertStoreShape } from "./store/contract.js";
export { createEpayAdapter, epaySign, epaySignBase } from "./channels/epay.js";
export { createChannels } from "./channels/index.js";
export { createHttpApi } from "./http-api.js";
export { createServer } from "./server.js";
export { computeIdentity } from "./reconcile.js";
export { LEDGER_FIELDS, ORDER_FIELDS, PENDING_QUOTA_FIELDS, PRODUCTION_DDL, WALLET_FIELDS } from "./schema.js";
export { parseUsdToMinor, formatMinor, MINOR_PER_USD } from "./money.js";
export { PaymentsError, ERROR_STATUS } from "./errors.js";
