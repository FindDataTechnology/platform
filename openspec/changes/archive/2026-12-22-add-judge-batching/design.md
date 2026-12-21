# Design: add-judge-batching

## Context

Tide 判官阶段（review + verify）卡片积压长期超过实施阶段。2026-12-13 实测 `~/.facet/tide.db`：implement pending 54，review pending 53，verify pending 24 = 77 张判官卡 vs 54 张实施卡。Memo B1（`openspec/changes/tide-runtime-optimization-set/notes/2026-12-12-b7-optimization-memo.md` §B1）已定修法：plan 级 `review_verify: combined` 合批 + docs-only 自动合批。当前代码库无 `review_verify` 字段（`git grep review_verify origin/main` → 零命中，remote main = 444987dd503bd3bfa945b7b2234c8c3397cca550）。

关键代码锚点：
- `server/tide-task-plan.js:419` `planCardSpecs` 一行→一卡
- `server/tide-task-plan.js:300` `resolveTaskNeeds` 链 verify→review
- `server/tide-task-plan.js:687` `mergeGateFor` 需 review 行 + verify 行，verify fallback `:729-752` 仅扫 implement 行 via `verifierGateEvidenceOf` (`:523`, byRole=verifier ∧ 四检 pass ∨ env_gated_pending)
- `scripts/tide-run-backlog.mjs:2262` `planCardSpecs` 调用点；`:2307-2309` prompt 由 kind 决定（reviewerPromptFor/verifierPromptFor）
- reviewer 归档经 `tide review-state`（`scripts/tide.mjs`），verifier 归档经 `node scripts/tide-regate.mjs <taskId> --role verifier`
- `recordReview` 在 `lib/wave-ledger.js:656`

## Goals / Non-Goals

**Goals**
- Plan 级 `review_verify: combined` 字段，仅接受 `combined`，其它值 validate 硬拒。
- Combined plan 仅生成一张 `bl-<change>--review-verify`（kind=review, role=tide-reviewer），prompt = reviewer 面 + verifier 面，双产物（wave_reviews 行 + task.gate byRole=verifier）均落。
- Docs-only 自动合批：implement 卡 `files` 全在 `openspec/**/*.md|*.yaml` ∪ `product-blueprints/*.yaml` 时自动视为 combined，dispatch 报告必须显式记录 `docs-only auto-combined`。
- `mergeGateFor` verify fallback 扩展：优先取 combined 判官卡的 verifier-grade task.gate，回退保留 implement 卡路径。单纯 review 行（无 verifier-grade task.gate）仍视为 verify 缺失。

**Non-Goals**
- 新 ledger schema、新 event kind。
- 改变非 combined plan 的 review/verify 分离流程。
- 引入新的角色或 kind。

## Decisions

### D1: Plan-level `review_verify: combined` field
`tasks.yaml` 顶层新增可选字段 `review_verify`，合法值仅 `combined`。`validateTaskPlan`（在 `server/tide-task-plan.js` 中）遇到其它值直接抛错。Combined plan 的 `planCardSpecs` 不再产出分离的 review/verify 两行，而是产出单张 `bl-<change>--review-verify`（kind=review, role=tide-reviewer），needs 保持指向 implement 卡 IDs。

### D2: Docs-only auto-combine
在 `planCardSpecs` 生成卡前，若 plan 无显式 `review_verify: combined`，但每张 implement 卡的 `files` 数组全匹配 `openspec/**/*.md`、`openspec/**/*.yaml` 或 `product-blueprints/*.yaml`，则隐式视为 combined。派发报告（`scripts/tide-run-backlog.mjs` 派发汇总）必须包含 `docs-only auto-combined` 字样，严禁静默合批。

### D3: Combined judge card prompt = reviewer face + verifier face
Combined 卡的 prompt 由 `scripts/tide-run-backlog.mjs:2307-2309` 拼装：先 `reviewerPromptFor`（要求写判词、调 `tide review-state` 落 wave_reviews），再 `verifierPromptFor`（要求跑 `node scripts/tide-regate.mjs <taskId> --role verifier`，该命令对非 verify 幂卡会写 task.gate byRole=verifier）。Worker 同一会话内顺序完成两面，两个产物必须齐全才算卡通过。

### D4: `mergeGateFor` verify evidence widened
现有 `mergeGateFor`（`server/tide-task-plan.js:687`）在缺 verify 行时走 fallback（`:729-752`），仅扫 implement 行的 `verifierGateEvidenceOf`。修改为：
1. 优先查 combined 判官卡（kind=review, role=tide-reviewer）是否有 `task.gate` 且 `byRole=verifier` 且四检 pass —— 直接作为 verify 证据。
2. 回退：沿用现有 implement 卡扫描逻辑（`verifierGateEvidenceOf`）。
3. 单纯 review 行（有 wave_reviews verdict pass 但无 verifier-grade task.gate）不计为 verify 通过 —— 负向对照场景。

### D5: Needs chain unchanged
Combined 卡 `needs` 直接引用 implement 卡 IDs（同现有 review 行），无新增依赖边。`resolveTaskNeeds`（`:300`）现有链 verify→review 逻辑对 combined 卡自然兼容（combined 卡同时满足 review 与 verify 角色）。

## Risks

| Risk | Mitigation |
|------|------------|
| 同一 worker 产出 review 判词与 gate 证据，独立性减半 | 双产物必须齐全（wave_reviews 行 + task.gate byRole=verifier）；非 docs-only 默认不合批，需显式声明 |
| Docs-only 判定误伤非文档变更 | 白名单严格限定 `openspec/**/*.md|*.yaml` + `product-blueprints/*.yaml`；dispatch 报告强制显式记录原因 |
| Legacy plan 行为回归 | 字段可选，legacy 路径完全保留；validate 仅在字段存在且非 `combined` 时拒 |
| `mergeGateFor` 优先级顺序导致 verify 证据来源混淆 | 明确优先 combined 卡 verifier-grade gate，回退 implement 卡；单元测试覆盖三路径 |

## Migration

- 现有 plans 零变更：`review_verify` 字段可选，不写则走 legacy 分离 review/verify。
- 显式采纳 combined：在 `tasks.yaml` 顶层加 `review_verify: combined`。
- Docs-only plans 自动受益，无需改动 tasks.yaml。
- 无数据库迁移、无 ledger schema 变更、无新 event kind。
