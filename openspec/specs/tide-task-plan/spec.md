# tide-task-plan Specification

## Purpose
TBD - created by archiving change tide-task-plan-and-role-stages. Update Purpose after archive.

## Requirements

### Requirement: 机器可读任务计划是派发的唯一来源

`tide` 编制下的 change MUST 携带 `tasks.yaml` 任务计划工件（由 project-local schema `tide` 的 task-plan 工件生成）。派发器 MUST 以 `tasks.yaml` 为唯一机器可读输入；`tasks.md` MUST 退化为人读投影，MUST NOT 再作为派发或交付判定的依据。无 `tasks.yaml` 的存量 change 可按 legacy 路径（整条 change 一张卡）派发，但报告 MUST 显式标注 `legacy`。

`tasks.yaml` 形状 MUST 至少含：`tasks[]`，每项 `{id, kind, role, change, repo, files[], acceptance[], needs[], cls}`，其中 `kind ∈ {implement, review, verify}`，`cls ∈ {codeable, env-gated}`，`needs` 是任务 id 数组（可为空）。

#### Scenario: 派发从任务计划分卡

- **WHEN** 对一个带 `tasks.yaml` 的 change 派发
- **THEN** 每个 `kind=implement` 任务生成一张独立任务卡（`bl-<change>--<taskid>`），卡的 role 取自任务的 `role` 字段，而非统一的 worker

#### Scenario: 无计划退回 legacy 并标注

- **WHEN** 派发一个没有 `tasks.yaml` 的存量 change
- **THEN** 走旧的整条 change 一卡路径，报告点名 `legacy`

### Requirement: 交付凭证不来自复选框

`tasks.yaml` 中每个任务的 `acceptance` MUST 是可执行判据数组（kind 取平台既有闭集，如 `file-contains`/`exit-code`/`command-succeeds`），MUST NOT 以「tasks.md 中出现 `- [x]`」作为任务的交付判据。任务结算的确定性 gate MUST 使用该任务自己的 acceptance 求值结果（并经 gate 的 CI/openspec 检查）。

#### Scenario: 任一复选框不足以证明交付

- **WHEN** worker 只编辑 tasks.md 勾选复选框而未产出 acceptance 判据能命中的实际交付
- **THEN** gate 对该任务 MUST NOT 给出 `pass`

#### Scenario: acceptance 真命中才交付

- **WHEN** 任务 acceptance 中每条判据在真实工作区上求值为 pass
- **THEN** gate 可依据平台四检流程给出 `pass`，任务进 done 的路径与现行 gate 语义一致

### Requirement: 任务计划可校验

任务计划 MUST 在派发前通过结构校验：`id` 唯一、`kind` 在闭集内、`needs` 只引用本计划内存在的 `id`、无环、`acceptance` 非空且 kind 在平台闭集内。任一不满足 MUST fail-loud 拒绝派发并点名任务 id 与违规字段。

#### Scenario: 悬空依赖被拒

- **WHEN** 某任务的 `needs` 引用了一个计划内不存在的 id
- **THEN** 派发 MUST 被拒绝并点名该 id

#### Scenario: 环依赖被拒

- **WHEN** 任务依赖图存在环
- **THEN** 派发 MUST 被拒绝并列出环上的 id 序列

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
