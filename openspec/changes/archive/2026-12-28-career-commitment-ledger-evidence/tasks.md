# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/career.yaml` 为 `us-a-commitment-ledger` 登记 `links.changes: [career-commitment-ledger-evidence]`（status 保持 ready，history v12），并新增 `acceptance.yaml`（2 条 `command-succeeds` 场景声明）与 `specs/career-commitment-ledger-evidence/spec.md`
- [x] 1.2 登记账内核、CLI、单测与场景探针已在场并核验：`lib/commitment-ledger.js`（纯函数零 IO）、`scripts/commitment-ledger.mjs`、`lib/commitment-ledger.test.mjs`（8 条单测）、`scripts/test-career-stories.mjs` 的 `us-a-commitment-ledger.acc-a-ledger-1` / `acc-a-ledger-2` 两条真跑 CLI 的场景判据

## 2. 验证

- [x] 2.1 `node scripts/check-story-acceptance-decl.mjs career-commitment-ledger-evidence` → 2 scenario declaration(s) valid
- [x] 2.2 `node scripts/test-career-stories.mjs --story us-a-commitment-ledger --scenario acc-a-ledger-1` 与 `--scenario acc-a-ledger-2` 均 pass；`node --test lib/commitment-ledger.test.mjs` 8/8 pass
- [x] 2.3 `openspec validate career-commitment-ledger-evidence --strict` 与 `node scripts/check-product-blueprint.mjs --strict product-blueprints/career.yaml` 通过；`git diff --check` 通过

## Workflow follow-up

- 归档到 `openspec/changes/archive/2026-12-28-career-commitment-ledger-evidence/` 并把 `specs/career-commitment-ledger-evidence/spec.md` 合并进 `openspec/specs/career-commitment-ledger-evidence/spec.md`；故事保持 `ready`，由 Tide gate/verdict 按证据判定是否 `verified`，实时缺口扫描不再把 `us-a-commitment-ledger` 当无载体故事。