# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/career.yaml` 为 `us-a-board-refresh` 登记 `links.changes: [career-board-evidence]`（status 保持 ready，history v10），并新增 `acceptance.yaml`（2 条场景声明）与 `specs/career-board-evidence/spec.md`
- [x] 1.2 看板实现与两条场景探针在场：`lib/career-board.js`、`scripts/career-board.mjs`、`scripts/test-career-stories.mjs`（`us-a-board-refresh.acc-a-board-1` / `acc-a-board-2`）

## 2. 验证

- [x] 2.1 `node scripts/check-story-acceptance-decl.mjs career-board-evidence` → 2 scenario declaration(s) valid
- [x] 2.2 `node scripts/test-career-stories.mjs --story us-a-board-refresh --scenario acc-a-board-1` 与 `--scenario acc-a-board-2` 均 pass
- [x] 2.3 `openspec validate career-board-evidence --strict` 与 `node scripts/check-product-blueprint.mjs changes --strict` 通过

## Workflow follow-up

- 归档时把 `specs/career-board-evidence/spec.md` 合并进 `openspec/specs/career-board-evidence/spec.md`。