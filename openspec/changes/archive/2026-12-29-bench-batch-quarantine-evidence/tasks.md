# Tasks

## 1. 故事证据载体

- [x] 1.1 补齐 `us-bench-batch-quarantine` 的实现与落盘账本：`lib/bench-batch-quarantine.js`（隔离/撤销纯规则 + 领域汇总自动排除并注明）、`lib/bench-quarantine-store.js`（append-only 账本落盘，损坏 fail-closed）、`lib/bench-pipeline-client.js`（`summarizePipelineDomains`）与 `server/bench-ops-mcp.js`（`bench_batch_quarantine` / `bench_batch_quarantine_revoke` / `bench_batch_quarantine_list` / `bench_domain_summary`）；`mcp.example.json` 显式转发 `BENCH_QUARANTINE_LEDGER`；`test/bench-batch-quarantine.test.mjs` 覆盖纯函数、store 与 MCP 工具面
- [x] 1.2 `scripts/test-bench-stories.mjs` 新增 `us-bench-batch-quarantine.acc-bench-q-1` 与 `acc-bench-q-2` 两条判据：直接 import 并调用 `lib/bench-batch-quarantine.js` 与 `lib/bench-quarantine-store.js` 的真实实现（真实临时目录落盘账本），断言隔离后该域汇总排除且批次/理由可查、复核撤销须附理由且入账、汇总恢复含该批并注明撤销
- [x] 1.3 新增 `acceptance.yaml`，以 `command-succeeds` 绑定两条场景到 `node scripts/test-bench-stories.mjs --story us-bench-batch-quarantine --scenario acc-bench-q-1|2`，expect `pass`
- [x] 1.4 新增 `specs/bench-batch-quarantine-evidence/spec.md` 规格增量（两场景口径 + 隔离/撤销账本行为 + 声明/蓝图双侧登记）
- [x] 1.5 `product-blueprints/bench.yaml` 为 `us-bench-batch-quarantine` 登记 `links.changes: [bench-batch-quarantine-evidence]`，version 5→6、updated 2026-12-29 并追加 history v6（`status: draft` 保持不变）

## 2. 验证

- [x] 2.1 `node scripts/test-bench-stories.mjs --story us-bench-batch-quarantine --scenario acc-bench-q-1` → pass（exit 0）
- [x] 2.2 `node scripts/test-bench-stories.mjs --story us-bench-batch-quarantine --scenario acc-bench-q-2` → pass（exit 0）
- [x] 2.3 既有 bench 场景判据（acc-bench-mcp-1/2、acc-bench-addr-1/2、acc-bench-pv-1/2）保持 pass
- [x] 2.4 `node --test test/bench-batch-quarantine.test.mjs` → tests 8 / pass 8 / fail 0
- [x] 2.5 相关既有 bench 单测（batch-list / batch-compare / batch-provenance / pipeline-client）通过
- [x] 2.6 `node scripts/check-story-acceptance-decl.mjs bench-batch-quarantine-evidence` → 2 scenario declaration(s) valid
- [x] 2.7 `node scripts/check-product-blueprint.mjs --strict product-blueprints/bench.yaml` → OK — 10 story(ies), version 6
- [x] 2.8 `openspec validate bench-batch-quarantine-evidence --strict` → valid
- [x] 2.9 biome check、`node --check`、`git diff --check` 通过

## Workflow follow-up

- 归档时把 `specs/bench-batch-quarantine-evidence/spec.md` 合并进 `openspec/specs/bench-batch-quarantine-evidence/spec.md`，由 Tide gate/verdict 按场景证据判定故事状态。
- `us-bench-batch-quarantine` 的 `status` 保持 `draft`，本 change 不手改蓝图状态。
