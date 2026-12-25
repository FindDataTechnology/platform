## ADDED Requirements

### Requirement: Goal Loop 契约 verification/execution 扩展与 round execution 持久化

`goal-loop/1` SHALL 接受可选 `verification`（`localCommand`/`ciCommand`/`timeoutMs`）与 `execution`（`space`/`project`/`node`/`repo`/`role`/`workerCapabilities`/`allowedHarnesses`/`maxTokens`/`deadlineSeconds`），未知字段或非法值 MUST 拒绝，缺省获得安全默认值。`goal_rounds` MUST 持久化 `execution JSONB`，`patchRoundExecution` MUST 合并写入并支持跨连接读回。

#### Scenario: verification/execution 默认值与非法值 fail-closed
- **WHEN** 声明一个未提供 verification/execution 的合法契约，或提供含未知字段 / timeoutMs=0 / maxTokens=50 / deadlineSeconds=0 的契约
- **THEN** 合法契约归一化出默认块；非法契约返回 `GOAL_CONTRACT_INVALID` 且不落库

#### Scenario: round execution 持久化与摘要暴露
- **WHEN** 对 open round 调用 `patchRoundExecution({workTaskId, workState, localVerify, ciVerify})` 后新建 store 读取 summary 与 detail
- **THEN** round.execution 保留合并后的全部字段，list summary 的 `openRound.execution` 与 `GET /api/goal/loops` 列表、详情均返回同一元数据

### Requirement: 自动缺口扫描与证据候选

系统 SHALL 提供 `scanRepoGaps`（schema `goal-loop-gaps/1`）从仓库真实状态发现候选：活跃 `openspec/changes/<id>/`（非 archive）生成 `change:<id>` 候选并附带未勾选任务数量与任务行证据；`product-blueprints/*.yaml` 中未 verified 且无活跃载体、无孤立链接且未被已归档 change 承载的故事生成 `story:<blueprint>:<storyId>` 候选。`verified` 故事、被活跃 change 承载的故事、被已归档 change 承载的故事 MUST 不生成候选。扫描 MUST 支持 `blueprint`、`domain`、`includeChanges`、`limit` 与 `excludeIds`，并按 `(value+riskReduction)/cost` 确定性排序。`facet goal scan` MUST 支持 `--dry-run`；带 `--goal` 非 dry-run 时追加候选，已存在 id MUST 跳过。

#### Scenario: 活跃 change 与未覆盖蓝图故事生成带证据候选
- **WHEN** 扫描一个含活跃 change（tasks.md 4 项未勾 / 1 项已勾）、verified 故事、被活跃/已归档 change 承载故事、无载体 ready/draft 故事与孤立链接故事的仓库
- **THEN** 返回候选包含 `change:<id>`（证据含“4 个未勾选任务（1 项已勾）”及未完成任务行）与 `story:<blueprint>:<storyId>`；verified 与已被活跃/已归档 change 承载的故事不出现；孤立链接故事证据列出缺失 change id

#### Scenario: 过滤/去重/limit 与 dry-run
- **WHEN** 传入 `blueprint`/`domain`/`includeChanges`、`excludeIds`、`limit` 或调用 `facet goal scan --goal <id> --dry-run`
- **THEN** 仅返回过滤范围内候选并保持确定性顺序；`excludeIds` 命中的候选被跳过并计入 `stats.skippedExisting`；`limit` 截断 `candidates`；不存在的仓库或越界 limit 返回结构化错误；dry-run 返回候选但 `added=0` 且目标候选队列不变

### Requirement: Facet work 执行适配器与独立验证事件回流

系统 SHALL 提供 Facet 通用执行适配器（`goal-loop-work/1`）：每个 `(round, localAttempts, ciRetries)` 映射为确定性 taskId 与合法 `run-card/1`（聚焦 prompt、一次性 cadence、deadline、harness 要求与能力集快照）。`driveGoal` MUST 以独立本地/CI 命令结果而非执行者自述推进状态，自动派发本地/CI 重试任务，并对未配置命令、no_executor、abandoned/predicate_failed/guard 走诚实分支。

#### Scenario: round 派生确定性聚焦 run-card 与能力集快照
- **WHEN** 对 round=2、localAttempts=2、ciRetries=1、已有 CI 红事件的 round 调用 `buildGoalRoundWorkCard`
- **THEN** taskId 为 `goal-<goalId>-r2-a2-c1`；card 含一次性 cadence、deadline.seconds_max、requires 与 allowed_harnesses、prompt 含目标/证据/CI 已红/禁止删改测试提示；card.capabilitySet 为带 digest 的 `capability-set/1` 快照；packs 目录缺失时卡仍合法且 `capabilitySetNote="packs_dir_missing"`

#### Scenario: committed 后独立本地/CI 命令驱动多轮回流与完成
- **WHEN** 目标配置 localCommand 首次失败第二次成功、ciCommand 首次失败第二次成功，drive 在任务 committed 后逐拍执行
- **THEN** 首次本地失败产生 `verify_local(ok=false)`、`local_attempt_failed` 并声明 `a2` 任务；本地绿产生 `local_green` 进 `ci_pending`，CI 红产生 `ci_red` 并声明 `a2-c1` 任务（prompt 含 CI 红历史）；最终本地绿+CI 绿产生 `ci_green`，round `verified`，全部候选完成时 goal `completed`；round.execution 持续记录 workTaskId/workState/localVerify/ciVerify

#### Scenario: 未配置命令与未执行/放弃/guard 的诚实分支
- **WHEN** 任务 committed 但未配置 localCommand；或无 executor 导致 `not_executed/no_executor`；或任务被 cancel/guard_false；或本地尝试预算耗尽
- **THEN** 未配置命令时返回 `awaiting_verification(reason=no_local_command)` 且 round 事件数为 0；no_executor 返回 `blocked_no_executor` 且 localAttempts 不变；abandoned/not_executed(guard_false) 记 `local_attempt_failed` 并派发下一尝试；预算用尽时 goal `paused(local_attempts_exhausted)` 且 openRound 为空

### Requirement: drive CLI、execution API 与只读看板面板

系统 SHALL 提供 `facet goal scan` 与 `drive` CLI（单行 JSON、结构化错误、`--no-dispatch`）。`GET /api/goal/loops` 列表与详情 MUST 暴露 round execution 元数据。`observability.html` MUST 增加只读 Goal Loop 面板展示目标/round/work/本地验证/CI 状态，接入 `refreshAll` 与 60s 定时器，失败 MUST 显式报错且不伪造零值。

#### Scenario: facet goal drive 单拍推进与 --no-dispatch
- **WHEN** 对已声明目标执行 `facet goal scan --goal` 与 `facet goal drive --scan --no-dispatch --work-backend memory`
- **THEN** scan 首次 `added=2`，再次扫描 `added=0` 且跳过已存在；drive 输出 actions 依次为 `scan`/`start_round`/`awaiting_task`，openRound 为 `local_converging` 且 execution 为空；第二次 drive 读取同一 round 仍返回 `awaiting_task`；`--limit 999` 与缺 `--goal` 的 drive 退出码 2 且 stderr 为 `{ok:false,error:{code:"USAGE",...}}`

#### Scenario: 列表/详情与看板展示 execution 元数据且失败不造零
- **WHEN** 打开 observability.html 并读取 `/api/goal/loops`（成功或失败）
- **THEN** 页面静态标记与 inline script 编译通过，表格展示 openRound 的 workTaskId、workState、localVerify/ciVerify 状态、pauseReason 与 decision；fetch 失败时写入“读取 /api/goal/loops 失败：”到 `#goalerr`；API 列表与详情测试均断言 execution 字段返回
