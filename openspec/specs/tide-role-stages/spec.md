# tide-role-stages Specification

## Purpose
TBD - created by archiving change tide-task-plan-and-role-stages. Update Purpose after archive.

## Requirements

### Requirement: 台账任务携带种类与依赖

`task_ledger` MUST 携带任务种类 `kind ∈ {implement, review, verify, merge}` 与依赖集 `needs`（任务 id 数组）。`planOffers` MUST 在 offer 前检查依赖门：`needs` 中任一任务未 `done` 时 MUST NOT offer 该任务；`needs` 引用不存在的任务 id 时 MUST fail-loud（拒绝该任务的 offer 并在事件面点名），MUST NOT 静默设为永久不 offer。

#### Scenario: 依赖未完成不 offer

- **WHEN** 一个 review 任务的 `needs` 指向的 implement 任务尚未 `done`
- **THEN** 该 review 任务保持 `queued`，Offer 计划列出其阻塞原因

#### Scenario: 悬空依赖 fail-loud

- **WHEN** 某任务的 `needs` 引用了台账中不存在的任务 id
- **THEN** 该任务 MUST NOT 被 offer，且 `task_events` MUST 记录具名错误（含悬空 id）

### Requirement: 审核与验证是真实任务阶段

同一 change 的审核与验证 MUST 以独立任务行存在（`kind=review` / `kind=verify`），MUST NOT 只表现为一张按 change 记的审核表或缺省被确定性代码取代。审核任务的 verdict MUST 按任务记录（pass/block），block MUST 带非空 reasons。

#### Scenario: 审核卡存在且留痕

- **WHEN** 一个 change 的 implement 卡进入 `done`
- **THEN** 其 review 任务可被 offer，审核完成后 verdict 与 reasons 落在该任务名下

#### Scenario: 打回必须带理由

- **WHEN** 审核任务给出 block
- **THEN** 记录的 reasons MUST 非空且逐条带证据指针（文件:行号或复跑命令）

### Requirement: done 只由确定性 gate 产生，审核 verdict 只影响合并准入

任务的 `done` MUST 仍只由确定性 gate 的 `pass` 产生（CI / acceptance / 文件白名单 / openspec strict 四项，语义与现行一致）；审核或验证任务的 LLM verdict MUST NOT 单独把任何任务置为 `done`。合并准入 MUST 同时要求：目标任务的 gate `pass` ∧ 其 change 的 review 任务 `pass` ∧ 其 change 的 verify 任务 `pass`（或 `env_gated_pending` 并注明未验尾项）。

#### Scenario: 审核通过但 gate 未 pass 不得合并

- **WHEN** review 任务为 pass 而目标任务 gate 为 `unknown`
- **THEN** 合并 MUST 被拒绝并点名缺失的 gate 结论

#### Scenario: gate 通过但缺审核不得合并

- **WHEN** 目标任务 gate 为 pass 而其 change 没有 review 任务 pass 记录
- **THEN** 合并 MUST 被拒绝并点名缺失的审核阶段

### Requirement: 阶段证据可追溯

每次审核/验证 verdict 与每次合并准入判定 MUST 写入 `task_events`，含任务 id、kind、verdict、reasons 摘要与时间；读面 MUST 能按 change 重建「implement → review → verify → merge」全链的每段结论。

#### Scenario: 全链可重建

- **WHEN** 读者按 change 取事件与任务行
- **THEN** 能无歧义列出四个阶段各自的结论与时间，缺段可见

### Requirement: 合并准入三证据

`kind=merge` 的准入判定 MUST 同时要求三件证据：目标任务的确定性 gate 结论为 `pass`、其 change 的 review 任务存在 `pass` verdict、其 change 的 verify 任务为 `pass` 或 `env_gated_pending`（后者 MUST 注明未验尾项）。缺任一 MUST 拒绝合并并点名缺失项。本条不与「完成判据」（tide-coding-fleet，工作区根 openspec）冲突：done 仍只由 gate pass 产生；本条约束的是**合并**而非完成。

#### Scenario: 仅本地测试不得标记完成

- **WHEN** 实施岗或验证岗仅提供本机单文件测试结果
- **THEN** 该 change MUST 保持 `ready` 状态，不得进入 `merged`
