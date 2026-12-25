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
