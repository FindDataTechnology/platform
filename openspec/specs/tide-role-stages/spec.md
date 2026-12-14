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

### Requirement: 判官 verdict 连续同值升级

同一 change 同一 task 的判官 verdict 在树未变更时连续出现相同非-pass 值达 N=2 次，SHALL 触发 escalate 事件而非继续派发判官或重跑实施。树在首次 block 后有提交时，SHALL 保持现有 rework 语义（新树得新 verdict），不升级。

#### Scenario: 连续两次同判词升级
- **WHEN** 同一 change 下同一 taskId 的 wave_reviews 尾部出现连续 2 条（或以上）相同的非-pass verdict（如 `block`），且自首条该 verdict 的 `at` 时间戳起，`openspec/changes/<change>/` 目录下**无任何 git 提交**（`git log -1 --format=%ct -- openspec/changes/<change>/` 返回空或时间戳 ≤ 首条 `at`），且当前回合有判官工作待决（judge 卡在池中且 `judgementPending === true`）
- **THEN** `planRound` 返回 `{ mode: "escalate", escalate: { taskId, verdict, streak, reason: "verdict-idempotent" } }`；驱动器写入**单条** `task.escalated` 事件（payload 含 `reason:"verdict-idempotent", taskId, verdict, streak`），打印人类可读行 `[escalate] change=<change> task=<taskId> verdict=<verdict> streak=<count> — tree unchanged since first block`；**不**派发任何 judge lane，**不**触发 implement 卡 rework/force-redo

#### Scenario: 树在首次 block 后有变更 → 不升级，走 rework
- **WHEN** 同一 change 下同一 taskId 的 wave_reviews 尾部出现连续 2 条相同的非-pass verdict，但自首条该 verdict 的 `at` 起，`openspec/changes/<change>/` 目录下**有至少一笔 git 提交**（提交时间戳 > 首条 `at`），且当前回合有判官工作待决
- **THEN** `planRound` **不**返回 `escalate` 模式；按现有逻辑进入 `verdictBlocked` / rework 模式（强制重跑 implement 卡或等待新 verdict）；**不**写入 `task.escalated` 事件

#### Scenario: verdict 交替出现 → streak 打断，不升级
- **WHEN** 同一 taskId 的 wave_reviews 尾部为 `block, pass, block` 或 `block, reject, block` 等非连续同 verdict 模式
- **THEN** `verdictStreak` 返回 `streak: 1`（仅计尾部最后一条）；`planRound` **不**触发 escalate（`count < 2`）

#### Scenario: 尾部 verdict 为 pass → streak 为 0，不升级
- **WHEN** 同一 taskId 的 wave_reviews 最新一行为 `verdict: "pass"`
- **THEN** `verdictStreak` 返回 `{ verdict: null, streak: 0, firstAt: null, lastAt: null }`；`planRound` **不**触发 escalate

### Requirement: escalate 事件幂等落账

同一 (change, taskId, streak) 的 escalate 事件 SHALL 仅写入一次；当 streak 计数增长时 SHALL 写入新事件并更新 streak 值；重复回合中 streak 未变 SHALL 不再追加事件。

#### Scenario: 同一 streak 计数不重复写入 escalated
- **WHEN** `planRound` 在连续回合中均满足 escalate 触发条件（`streak.count >= 2` 且 `!treeChangedSince` 且判官待决），且 ledger 中该 taskId **最近一条**事件已为 `task.escalated` 且其 payload `streak >= 当前 streak.count`
- **THEN** 驱动器**不再**追加新的 `task.escalated` 事件；本回合无副作用（除打印外）

#### Scenario: streak 增长时写入新 escalated
- **WHEN** 连续回合满足 escalate 条件，且 ledger 最近一条 `task.escalated` 的 payload `streak < 当前 streak.count`
- **THEN** 驱动器追加**单条**新的 `task.escalated` 事件，payload 更新 `streak` 为当前计数
