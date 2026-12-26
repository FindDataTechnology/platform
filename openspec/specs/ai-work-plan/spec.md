# ai-work-plan Specification

## Purpose

为 Tide/Facet 提供 AI 统筹的执行计划能力（`execution-plan/1`）：AI 不仅拆任务清单，而是给出一份可校验、可调度、可留痕的执行计划——目标与判据、岗位/能力/权限/预算、带实现思路的卡片及自动聚类、依赖波次、验证方式与合并收口安排；计划保存到本地计划库，并可物化为 Tide wave + task_ledger 卡片（含自动 merge 卡）。核心目标是在保留 AI 主动性（怎么拆卡、派给谁、何时并行）的同时，用 Harness 约束（最小权限、文件边界、无环依赖、同波文件不重叠、合并必须等全部实现卡）阻止退化成无约束的概率生成。

## Requirements

### Requirement: `execution-plan/1` 契约校验与硬约束

系统 SHALL 通过纯函数 `validateExecutionPlan(raw)` 校验并归一化 `execution-plan/1`：顶层必需 `planId/goalId/title/objective/acceptance`，`roles` 与 `cards` 非空；未知字段 MUST 被拒绝。`single_session` MUST 只允许 1 张卡，多卡必须显式 `multi_session`；`implement` 卡 MUST 有非空 `approach`、非空 `files` 和可执行 `acceptance`；`needs` MUST 引用存在的卡且无环；同一波次（无依赖关系）内两张卡声明同一文件 MUST 返回 `PARALLEL_FILE_OVERLAP`；缺失聚类的卡 MUST 自动按共享文件/依赖关系聚类（`cluster-N`）。

#### Scenario: 合法多卡计划通过并自动排波次
- **WHEN** 一个 `multi_session` 计划包含两张独立 implement 卡与一个 `merge.auto` 收口
- **THEN** `validateExecutionPlan` 返回 `ok=true`；`plan.schedule.waves` 按 needs 分层；`plan.schedule.merge.wave` 在全部卡之后；对归一化后的 `plan` 再校验仍返回 `ok=true`（null 字段不会破坏往返）

#### Scenario: 越界与冲突 fail-closed
- **WHEN** 计划声明 `resource:"*"`、reviewer/verifier 拥有 `update/delete`、implementer 拥有 `delete`、缺失 `approach/files/acceptance`、依赖成环，或同波两卡修改同一文件
- **THEN** 校验返回 `ok=false` 与结构化错误码（`ROLE_PERMISSION_TOO_BROAD` / `ROLE_PERMISSION_UNSAFE` / `CARD_APPROACH_REQUIRED` / `CARD_FILES_REQUIRED` / `ACCEPTANCE_REQUIRED` / `CARD_NEEDS_CYCLE` / `PARALLEL_FILE_OVERLAP`），`plan=null`

### Requirement: 岗位权限上限与合并收口约束

`roles[].kind` MUST 属于 `implementer|reviewer|verifier|steward|operator`；`permissions` 每项 MUST 通过既有 `lib/rbac-decision.js` 的 `validatePolicy`，且动作上限固定：implementer 可 `read/create/update/call`，reviewer/verifier 仅 `read/call`，operator 仅 `read/call`，只有 steward 可 `delete`。`merge.mode=auto` MUST 指定存在的 role，提供非空可执行 acceptance，且 `after` MUST 包含全部 implement 卡。

#### Scenario: 自动合并必须收口全部实现卡
- **WHEN** `merge.mode=auto` 但 `after` 漏掉一张 implement 卡、`role` 不存在或 acceptance 为空
- **THEN** 返回 `MERGE_MISSING_IMPLEMENT` / `MERGE_ROLE_UNKNOWN` / `ACCEPTANCE_REQUIRED`；补齐后才能物化

### Requirement: AI 规划器协议、容错抽取与校验重试

`lib/execution-plan-planner.js` SHALL 将紧凑的 goal + repoFacts + roleCatalog 交给可注入 runner，要求只返回 JSON；`extractPlannerJson` MUST 容忍 Markdown fenced、前后解释文本与字符串内括号；网络/进程失败 MUST 直接返回 `PLANNER_RUNNER_FAILED` 不重试；解析或校验失败 MUST 在原 prompt 追加错误列表后重试（有界 `maxAttempts`）；模型省略的 `goalId/title/objective/acceptance/planId` MUST 用 goal 输入补齐而不篡改验收。

#### Scenario: 第一次越权、第二次修正后通过
- **WHEN** fake runner 第一次返回含 `*` 权限的计划、第二次返回合法计划，`maxAttempts=2`
- **THEN** 返回 `ok=true`、`attempts=2`；第二次 prompt 包含上次的 `ROLE_PERMISSION_TOO_BROAD` 错误

### Requirement: 本地计划库与 Tide 物化

`lib/execution-plan-store.js` SHALL 将 record 持久化到 `FACET_EXECUTION_PLANS_DIR` 或 `~/.facet/execution-plans/<planId>.json`（`execution-plan-record/1`：plan/applied/createdAt/updatedAt），保存时保留已有 applied 状态。`server/execution-plan-tide.js` MUST 将计划物化为新 wave + `bl-<planId>--<cardId>` 卡片（`wave-ledger`），把卡片 kind/needs/role/pack/agent/harness/capabilities/permissions/planId/planCardId 写入 `card.source.tide`；`merge.mode=auto` MUST 生成 `bl-<planId>--merge` 收口卡（ledger kind=review、role=tide-steward、needs=after 卡、`source.tide.merge=true`）；重复 taskId MUST 在创建 wave 前以 `TASK_DUPLICATE` 拒绝。

#### Scenario: 计划物化后可读回卡片角色与依赖
- **WHEN** 对包含 `impl-a -> impl-b` 与 auto merge 的计划调用 `materializeExecutionPlan`
- **THEN** 新 wave 写入计划聚类；台账含 3 行；impl-b 的 needs 指向 impl-a；impl-a 卡携带 `tide-implementer`/pack/capabilities/permissions；merge 卡携带 `tide-steward` 与 `merge=true` 且 needs 指向两张卡；卡 prompt 含实现思路与权限边界

### Requirement: CLI 与只读 HTTP 可见面

`facet plan propose|list|show|validate|apply|status` SHALL 可用：`propose` 默认通过 `facet chat --harness <name> --json` 调 AI 并保存（`--dry-run` 只输出 prompt）；`validate/list/show` 不触碰 Tide 数据库；`apply` 将计划物化并写回 `applied`（已物化时除非 `--force` 返回 `PLAN_ALREADY_APPLIED`）；`status` MUST 读取 Tide 台账并用 `derivePlanState` 输出 `nextAction` 与 ready/running/blocked/merge 状态。HTTP `GET /api/execution-plans` 与 `GET /api/execution-plans/:planId` MUST 与既有读面同鉴权（匿名 401、未知 plan 404、非法 id 400），返回 `execution-plan-api/1`。

#### Scenario: 命令行规划→物化→读状态闭环
- **WHEN** 依次运行 `facet plan propose`（fake runner）、`apply --db <sqlite>`、`status --db <sqlite>`
- **THEN** 计划保存并出现在 `list/show`；apply 返回 waveId/taskIds/mergeTaskId；status 返回 `nextAction="run"`、首卡 ready、台账任务状态 queued；重复 apply 返回退出码 1 与 `PLAN_ALREADY_APPLIED`