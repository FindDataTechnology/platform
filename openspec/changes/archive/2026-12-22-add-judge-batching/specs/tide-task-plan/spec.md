# tide-task-plan — spec delta

## ADDED Requirements

### Requirement: Combined judge card generation for plans with review_verify: combined

When a plan declares `review_verify: combined`, the planner SHALL collapse the separate review and verify cards into a single combined judge card that produces both review verdict and verifier gate evidence.

#### Scenario: 显式 combined 计划仅生成一张合批卡
- **WHEN** tasks.yaml 顶层包含 `review_verify: combined` 且含 implement、review、verify 三类行
- **THEN** planCardSpecs 返回的 cards 数组仅含一张 kind=review, role=tide-reviewer, id 以 `--review-verify` 结尾的卡；不含单独的 review 卡与 verify 卡

#### Scenario: 合批卡 prompt 含 reviewer 面与 verifier 面双产物要求
- **WHEN** 派发 combined 计划的合批卡
- **THEN** 生成的 prompt 必须同时包含：① reviewer 面指令（写判词、调 `tide review-state` 落 wave_reviews 行）；② verifier 面指令（跑 `node scripts/tide-regate.mjs <taskId> --role verifier` 落 task.gate byRole=verifier）

#### Scenario: 合批卡 needs 指向 implement 卡 IDs
- **WHEN** 解析 combined 计划的合批卡
- **THEN** 该卡的 needs 字段与原 review 行一致，指向所有 implement 卡的 id；无额外依赖边

### Requirement: Docs-only auto-combine and mergeGateFor verify evidence widening

Plans whose implement cards only touch documentation files (openspec/**/*.md|*.yaml + product-blueprints/*.yaml) SHALL be automatically treated as combined. The mergeGateFor verify fallback SHALL be widened to accept verifier-grade gate evidence from the combined judge card.

#### Scenario: 纯文档变更计划自动视为 combined 且派发报告显式记录原因
- **WHEN** 计划无显式 `review_verify: combined`，但每张 implement 卡的 files 全匹配 `openspec/**/*.md|*.yaml` 或 `product-blueprints/*.yaml`
- **THEN** planCardSpecs 视为 combined 仅生成合批卡；派发汇总报告必须包含字符串 `docs-only auto-combined`

#### Scenario: mergeGateFor 优先接受合批卡的 verifier-grade task.gate 作为 verify 证据
- **WHEN** 合批卡已完成且拥有 byRole=verifier 且四检 pass 的 task.gate，且计划无单独 verify 行
- **THEN** mergeGateFor 必须返回该 gate 作为 verify 证据，verify 阶段判定通过

#### Scenario: 仅有 review 行无 verifier-grade gate 的计划 verify 仍判定缺失（负向对照）
- **WHEN** 计划含 review 行（wave_reviews verdict pass）但无 verify 行，且无合批卡，且 implement 卡无 verifierGateEvidenceOf
- **THEN** mergeGateFor 必须返回 verify 证据缺失，verify 阶段判定不通过
