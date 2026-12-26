# goal-loop Specification

## Purpose

为 FACET 提供通用目标驱动自迭代控制面（Goal Loop）：用户用 `goal-loop/1` 契约声明目标、完成定义、非目标、预算与带证据候选，系统按确定性分数选出下一项并持久化 round（本地多轮收敛后再进 CI 裁决）；预算耗尽、连续无进展或人工暂停时产出 `goal-loop-decision/1` 决策包。状态写入共享 PostgreSQL 的 `goal_loops`/`goal_rounds`，经 `facet goal` CLI 与只读 `/api/goal/loops` API 暴露；不绑定 Tide，也不做自动部署或不可逆操作。

## Requirements

### Requirement: Goal Loop 契约校验与持久化

系统 SHALL 校验并归一化 `goal-loop/1` 目标契约：缺省预算为 `maxRounds=10`、`maxLocalAttemptsPerRound=4`、`maxCiRetriesPerRound=2`、`maxNoProgressRounds=2`；未知顶层字段、非法预算、缺失 `definitionOfDone`、重复候选 id MUST 被拒绝。`autonomy.allowIrreversible=true` 或 `allowDeploy=true` MUST 返回 `GOAL_IRREVERSIBLE_NOT_ALLOWED`。目标与候选 MUST 持久化在共享 PostgreSQL 的 `goal_loops` 表；未配置 PG MUST 返回 `GOAL_LOOP_PG_REQUIRED` 且不得回退 SQLite。

#### Scenario: 合法契约落库后可跨连接读回
- **WHEN** 通过 `facet goal declare --file goal.json` 或控制器声明一个包含带证据候选的契约
- **THEN** 返回 `ok:true`、`goal.status="active"` 与归一化预算；新建 PG 连接仍能通过 `getGoal` / `facet goal show` 读回同一契约与候选

#### Scenario: 非法契约与不可逆自治 fail-closed
- **WHEN** 契约缺 `definitionOfDone`、含未知字段、预算为 0、候选缺 `evidence`，或设置 `allowIrreversible=true`
- **THEN** 声明失败并返回结构化错误码（`GOAL_CONTRACT_INVALID` / `GOAL_CANDIDATE_INVALID` / `GOAL_IRREVERSIBLE_NOT_ALLOWED`），PG 不写入该 goal

### Requirement: 证据候选确定性排序

`rankCandidates` SHALL 按 `score=(value+riskReduction)/max(cost,0.1)` 降序排序；同分时 MUST 依次按 `value+riskReduction` 降序、`cost` 升序、`id` 升序。`tick` MUST 只在未验证且未放弃的候选中选择最高分者，已验证或已放弃的候选 MUST NOT 重复入选。

#### Scenario: 高价值候选先入选，同分按稳定顺序
- **WHEN** 目标下有低价值候选与高价值候选各一个，且存在同分候选
- **THEN** `decideNextAction` 返回 `action="start_round"` 与分数最高的候选；同分候选按约定的价值/成本/id 顺序稳定排序；已验证或 abandoned 的候选不再出现在 eligible 中

### Requirement: 本地收敛与 CI 回流的双层轮次状态机

每轮 round SHALL 以 `local_converging`、`localAttempts=1` 开始。`local_attempt_failed` MUST 在前 `maxLocalAttemptsPerRound-1` 次只递增尝试并保持 `local_converging`，最后一次将 round 与 goal 置 `paused`（`local_attempts_exhausted`）。`local_green` MUST 转入 `ci_pending`；`ci_red` MUST 在 `maxCiRetriesPerRound` 内回到 `local_converging` 并递增 `ciRetries`，超过则暂停（`ci_retries_exhausted`）；只有 `ci_green` 可把 round 置 `verified`。

#### Scenario: 本地多轮失败触发暂停
- **WHEN** 预算 `maxLocalAttemptsPerRound=2`，round 连续收到两次 `local_attempt_failed`
- **THEN** 第一次后 `localAttempts=2` 且仍为 `local_converging`；第二次后 round 与 goal 均为 `paused`，`pauseReason="local_attempts_exhausted"`，返回 `goal-loop-decision/1` 决策包

#### Scenario: CI 红回流本地并在超预算后暂停
- **WHEN** round 经 `local_green` 进入 `ci_pending`，连续收到 `ci_red`
- **THEN** 预算内每次 `ci_red` 回到 `local_converging` 且 `ciRetries+1`；超过预算时 round 与 goal 暂停于 `ci_retries_exhausted`；`ci_green` 才置 `verified` 并在全部候选 verified 时把 goal 置 `completed`

### Requirement: 并发 tick 单 open round 与 PG 持久化

`goal_rounds` MUST 建立部分唯一索引，使同一 goal 至多存在一个 `status IN ('local_converging','ci_pending')` 的 round；并发 tick MUST 恰好一个成功 `start_round`，其余返回 `wait_round` 且指向同一 round。所有 goal/round 状态、事件日志与计数 MUST 持久化到 PostgreSQL，控制器每次判断 MUST 从持久层读取而非依赖进程内缓存。

#### Scenario: 并发 tick 不产生双开轮次
- **WHEN** 同一 goal 没有 open round 时并发调用两次 `tickGoal`
- **THEN** 两次结果的动作集合恰为 `start_round` 与 `wait_round`，且两者 `round.roundId` 相同；数据库 `goal_rounds` 只有一条该 goal 的 open round

#### Scenario: 暂停后 resume 取消旧 round 并重开
- **WHEN** goal 因 `local_attempts_exhausted` 暂停且存在 paused round，随后调用 `facet goal resume` 再 `tick`
- **THEN** 目标恢复 `active`、清空 `pauseReason/decision`；旧 paused round 置 `cancelled`（`pauseReason="resumed"`）并保留事件；下一拍为同一候选创建新 round

### Requirement: 自动停机决策包与只读可见面

达到轮次预算、连续放弃达到 `maxNoProgressRounds`、无可用候选或收到人工 `pause` 时，系统 MUST 将目标置 `paused`（全部候选通过则 `completed`）并持久化 `goal-loop-decision/1` 决策包（含 goalId/reason/summary/stats/nextSteps）。`facet goal` 命令族与 `GET /api/goal/loops`、`GET /api/goal/loops/:goalId` MUST 可读取这些状态：API 匿名 MUST 401、未知 goal MUST 404、缺 PG MUST 503。

#### Scenario: 预算或无进展触发停机并带决策包
- **WHEN** 目标达到 `maxRounds`、连续 `maxNoProgressRounds` 轮 abandon、或已无 eligible 候选
- **THEN** tick 返回 `action="pause"` 与对应 `reason`，goal 持久化为 `paused` 且 `decision.schema="goal-loop-decision/1"`、`decision.nextSteps` 非空；后续 tick 返回 `idle` 不会继续开轮

#### Scenario: 只读 API 与 CLI 状态一致
- **WHEN** 通过 `GET /api/goal/loops?space=tide` 与 `GET /api/goal/loops/:goalId` 读取已声明目标，或通过 `facet goal status --goal <id>` 读取
- **THEN** API 返回 `goal-loop-api/1` 的摘要/契约/rounds/stats/nextAction；匿名请求 401，未知 id 404，缺 PG 503；CLI status 返回同一 goal 状态与下一步动作（如 `start_round` 与最高分候选 id）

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

### Requirement: Goal Loop 契约 artifacts 声明校验
`goal-loop/1` SHALL 接受可选 `artifacts` 声明（`id/title/description/kind/audience/path/requiredStatus/requireFresh/minRevision/sources/evidence/tags`），默认 `requiredStatus="published"`、`requireFresh=true`、`minRevision=1`；未知字段、非法枚举、重复 id 或非法 `minRevision` MUST 返回 `GOAL_CONTRACT_INVALID` 且不落库。

#### Scenario: 契约声明 artifacts 的默认值与非法值
- **WHEN** 声明包含合法 `artifacts` 的 `goal-loop/1` 契约，或声明含未知字段 / 非法枚举 / 重复 artifact id / `minRevision=0` 的契约
- **THEN** 合法契约归一化出默认 `requiredStatus="published"`、`requireFresh=true`、`minRevision=1`；非法契约返回 `GOAL_CONTRACT_INVALID` 且不落库

### Requirement: Artifact 门禁判定与 Goal 停机语义
系统 SHALL 提供 `goal-loop-artifact-gate/1` 纯核心，按 Artifact Ledger 状态与文件新鲜度判定 `satisfied` 或缺口（`awaiting_review/awaiting_publish/changes_requested/rejected/draft/status_below_required/revision_too_low/missing/archived/missing_file/stale/unchecked`）。声明 artifacts 时门禁 MUST 驱动停机：可执行缺口→`artifact_gaps`，仅待评审/发布→`wait_artifacts`，门禁 `ok` 才 `complete(artifacts_verified)`；自动登记只可提交 `in_review`，缺 store fail-closed 为 `unchecked`。

#### Scenario: 产出物未评审不完成、发布后达标完成
- **WHEN** 目标候选已验证但声明产出物仍为 `draft`/`in_review`，随后产出物被显式评审通过并发布且文件新鲜
- **THEN** 门禁先给出 `awaiting_review` / `awaiting_publish` 缺口候选与 `artifact_gaps` 或 `wait_artifacts`，目标不得 `completed`；发布后门禁 `ok=true`，下一拍 `complete` 且 reason=`artifacts_verified`

#### Scenario: 缺文件、漂移与缺 store 的诚实失败
- **WHEN** 声明产出物文件缺失或登记后被修改导致新鲜度不是 `ok`，或调用方未注入 Artifact store
- **THEN** 门禁分别报告 `missing_file` / `stale` / `unchecked` 缺口并返回 `artifact_gaps` 或维持等待，不得把未达标产出物判为完成

### Requirement: Artifact 门禁控制器与执行适配器接线
Goal Loop 控制器与执行适配器 SHALL 接受 `artifactStore/artifactTenant/baseDir` 并在视图、tick、event、`driveGoal` 中输出 `artifactGate`/`declaredArtifacts`。`driveGoal` MUST 合并 artifact 缺口候选、本地验证绿后自动登记 path 产出物（失败记 `artifact_register_failed` 且不发 `local_green`），并在 round prompt 注入产出物要求与禁止伪造评审规则。

#### Scenario: drive 自动登记、等待评审与缺口回流
- **WHEN** 对声明 artifacts 的目标执行 `driveGoal`，候选本地验证通过但产出物尚未评审
- **THEN** 驱动自动登记 path 产出物为待评审并输出 `awaiting_artifacts` / `artifact_gaps` 与 `artifactGate`，不宣称完成；登记失败时记录 `artifact_register_failed` 且不发 `local_green`

### Requirement: Artifact 门禁的 CLI、API 与看板可见面
`facet goal` CLI MUST 支持 `--artifact-tenant`、`--no-artifacts` 并让 show/status/tick/event/resume/drive 加载门禁；`GET /api/goal/loops` 列表与详情 MUST 暴露 `artifactGate`；`observability.html` Goal Loop 表格 MUST 展示“产出物门禁”列；缺 store 显示 `unchecked`，不得伪造达标。

#### Scenario: CLI/API/看板暴露 artifact gate
- **WHEN** 运行 `facet goal show|status|tick|event|resume`、`GET /api/goal/loops` 或打开 observability Goal Loop 面板
- **THEN** CLI JSON、API 摘要/详情与看板表格均返回/展示同一 `artifactGate`（如 `1/1 达标 ✓` 或缺口原因），`--no-artifacts` 可显式关闭扫描，缺 store 显示 `unchecked`
