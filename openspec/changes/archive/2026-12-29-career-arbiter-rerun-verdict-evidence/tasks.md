# Tasks

## 1. 故事证据载体（story-evidence 收口）

- [x] 1.1 复核既有实现覆盖两条蓝图验收场景：`lib/verdict-rerun.js`（`checkCriteriaIntegrity` / `resolveFrozenCriteria` / `rerunVerdict` / `rerunAndRegister`）、`scripts/verdict-rerun.mjs`（`rerun` / `check` / `--from-receipt` / `--criteria current`）、`lib/commitment-ledger.js`（`rerunOf` 关联与读面 `reruns` 派生），不重复实现、不改既有代码
- [x] 1.2 运行 `node --test lib/verdict-rerun.test.mjs` → tests 11 / pass 11 / fail 0（退出码 0）
- [x] 1.3 运行 `node scripts/test-career-stories.mjs --story us-h-arbiter-rerun-verdict --scenario acc-h-arbiter-1` → pass（exit 0）
- [x] 1.4 运行 `node scripts/test-career-stories.mjs --story us-h-arbiter-rerun-verdict --scenario acc-h-arbiter-2` → pass（exit 0）
- [x] 1.5 新增 `openspec/changes/career-arbiter-rerun-verdict-evidence/acceptance.yaml` 与 `specs/career-arbiter-rerun-verdict-evidence/spec.md`，以 `command-succeeds` 声明覆盖 `acc-h-arbiter-1` / `acc-h-arbiter-2`
- [x] 1.6 在 `product-blueprints/career.yaml` 为 `us-h-arbiter-rerun-verdict` 登记 `links.changes: [career-arbiter-rerun-verdict-evidence]`，蓝图 version 21→22、updated 2026-12-29 并追加 history v22（故事正文、两条验收场景与 `status: ready` 不变）

## 2. 验证

- [x] 2.1 `node scripts/test-career-stories.mjs --story us-h-arbiter-rerun-verdict --scenario acc-h-arbiter-1` → pass（exit 0）
- [x] 2.2 `node scripts/test-career-stories.mjs --story us-h-arbiter-rerun-verdict --scenario acc-h-arbiter-2` → pass（exit 0）
- [x] 2.3 `node --test lib/verdict-rerun.test.mjs` → tests 11 / pass 11 / fail 0
- [x] 2.4 `node scripts/check-story-acceptance-decl.mjs career-arbiter-rerun-verdict-evidence` → 2 scenario declaration(s) valid
- [x] 2.5 `node scripts/check-product-blueprint.mjs --strict product-blueprints/career.yaml` → OK — 23 story(ies), version 22
- [x] 2.6 `openspec validate career-arbiter-rerun-verdict-evidence --strict` → valid
- [x] 2.7 `node --check`、`git diff --check` 通过

## 3. 诚实边界 / 未做（不改故事状态）

- [x] 3.1 蓝图场景写「复跑证据第三方可独立执行」：自包含 `verdict-rerun-evidence/v1` 证据包（冻结判据全文 + 观测/探针路径）加 `reproduce` 命令；第三方需持共享承诺登记账本（含旧裁决与历史判据定义）与 Node 运行时；不接中心化复跑服务、不联网
- [x] 3.2 蓝图场景写「判据在派发后被改动（违规）→ 系统指出不一致并拒绝以新判据裁决老承诺」：`checkCriteriaIntegrity` / `verdict-rerun check` 逐条比对裁决快照 `criterionVersions` 与承诺当前判据版本（升版/新增/移除/定义缺失），不一致即 `CRITERIA_VERSION_MISMATCH` 且 `refused=true`；显式 `criteriaSource=current` / `--criteria current` / 显式版本与快照不符时拒绝且账本零改动
- [x] 3.3 复跑内核不判断观测证据内容的语义真伪（只校验可复跑引用并剔除执行者/声明人自评），不替代外部探针执行
- [x] 3.4 本包不修改 `lib/verdict-rerun.js` / `scripts/verdict-rerun.mjs` / `lib/verdict-rerun.test.mjs` / `scripts/test-career-stories.mjs` 的既有实现；不改 `commitment-ledger/v1` schema；不改 `server.js` / `lib/rbac-host-routes.js` / `rbac/services/facet-host.json`；故事 `status` 保持 `ready`，不手改 verified

## Workflow follow-up

- 归档 `career-arbiter-rerun-verdict-evidence` 时按流程把 `specs/career-arbiter-rerun-verdict-evidence/spec.md` 合并进 `openspec/specs/`。
- `product-blueprints/career.yaml` 的 `us-h-arbiter-rerun-verdict` `status` 保持 `ready`，由 Tide gate/verdict 按场景证据结算。