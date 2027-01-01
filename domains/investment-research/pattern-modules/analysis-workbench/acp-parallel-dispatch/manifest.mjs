// @generated-by: domain-pattern/analysis-workbench@0.5.0 module=acp-parallel-dispatch
export default {
  "schema": "domain-pattern-module/v1",
  "domain": "investment-research",
  "pattern": {
    "id": "analysis-workbench",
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
