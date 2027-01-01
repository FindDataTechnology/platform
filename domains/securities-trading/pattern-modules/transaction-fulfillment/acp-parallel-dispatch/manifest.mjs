// @generated-by: domain-pattern/transaction-fulfillment@0.5.0 module=acp-parallel-dispatch
export default {
  "schema": "domain-pattern-module/v1",
  "domain": "securities-trading",
  "pattern": {
    "id": "transaction-fulfillment",
    "version": "0.5.0"
  },
  "module": "acp-parallel-dispatch",
  "kind": "generated",
  "responsibility": "按 change 体量选择 single/small-batch/goal-session 并在 ACP 并行执行",
  "artifacts": [
    "派发策略回执",
    "批次 CI 与显式 release 证据"
  ],
  "status": "pending"
};
