# Tasks: erp-demo-tenant-replay-evidence

## 1. 故事证据载体

- [x] 1.1 补齐 erp 故事 `us-erp-demo-tenant-replay` 的场景证据载体：新增判据口径器 `lib/erp-demo-tenant-replay.js`（`resetAndReplayDemoTenant` / `computeBalances` / `isDemoTenant`，仅演示租户可重置、非演示租户 `NON_DEMO_TENANT` 且账本不变）、如实标注非线上回执的 fixture `test/fixtures/erp/demo-tenant-replay.json` 与 12 条单测 `test/erp-demo-tenant-replay.test.mjs`；`scripts/test-erp-stories.mjs` 增加 `acc-erp-rp-1` / `acc-erp-rp-2` 两条场景判据；新增 `acceptance.yaml`（2 条 `command-succeeds` 声明）与 `specs/erp-demo-tenant-replay-evidence/spec.md`；`product-blueprints/erp.yaml` 登记 `links.changes: [erp-demo-tenant-replay-evidence]`（version 7→8，status 保持 draft）。验收：`node scripts/check-story-acceptance-decl.mjs erp-demo-tenant-replay-evidence` 输出 `2 scenario declaration(s) valid`

## 2. 验证

- [x] 2.1 复跑 `node scripts/test-erp-stories.mjs --story us-erp-demo-tenant-replay --scenario acc-erp-rp-1` 与 `--scenario acc-erp-rp-2` 均 `pass`；`node --test test/erp-demo-tenant-replay.test.mjs` tests 12 / pass 12；`node scripts/check-story-acceptance-decl.mjs erp-demo-tenant-replay-evidence`、`openspec validate erp-demo-tenant-replay-evidence --strict` 与 `node scripts/check-product-blueprint.mjs --strict product-blueprints/erp.yaml` 均通过

## Workflow follow-up

- 归档时用 `openspec archive erp-demo-tenant-replay-evidence --yes` 把 `specs/erp-demo-tenant-replay-evidence/spec.md` 合并到 `openspec/specs/erp-demo-tenant-replay-evidence/spec.md`；故事 status 保持 draft，由 Tide gate/证据链判定。