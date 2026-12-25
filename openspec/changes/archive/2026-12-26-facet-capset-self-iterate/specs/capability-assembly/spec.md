## ADDED Requirements

### Requirement: 手机派单真实入口自动装配能力集

`POST /api/facet/mobile/work` SHALL 在声明 run card 之前自动装配 `capability-set/1` 快照并挂到 `card.capabilitySet`：`goal` 缺省为 `prompt`，可选 `role` 与 `profile`（多角色档案未给 `role` 报 `PROFILE_ROLE_REQUIRED`）。装配权限 MUST fail-closed；目录缺失/为空或档案/装配失败 MUST 在 `engine.declare` 前返回结构化 400，不静默声明未装配的卡。响应与任务读面 SHALL 暴露能力集摘要与 `verificationCalibrations[]`，结算记录 MUST 带快照摘要与 selected。

#### Scenario: 手机派单自动带快照并可在结算记录追溯
- **WHEN** 已认证用户向在线节点承载的项目 POST `/api/facet/mobile/work` `{project,prompt:"请修复组件 widget",role:"builder"}`
- **THEN** 返回 201，响应与存储卡都带 `capabilitySet`（digest 一致、selected 含匹配能力、缺权限能力计入 excludedCount）；节点 tick 结算后 evidence 与 ledger 的 `capabilitySet` 含同一 digest 与 selected

#### Scenario: profile 按 id + role 装配，多角色缺 role 结构化拒绝
- **WHEN** POST 带 `profile:"demo", role:"builder"`，以及同 profile 不带 role
- **THEN** 前者 201 且 selected 由 profile 的 required 装配并回传 `profile{id:"demo",role:"builder"}`；后者 400 `PROFILE_ROLE_REQUIRED`

#### Scenario: 目录缺失或非法在声明前失败闭锁
- **WHEN** packs 目录不存在/为空时 POST 派单
- **THEN** 返回 400 `INVALID_CATALOG`，store 中任务数不增加（未声明任务）

### Requirement: 验证体系校准被新声明卡消费并随结算留痕

宿主 SHALL 提供 `activeVerificationCalibrations` 从 capability-revisions/1 账本读取已 applied 的 verification-system 校准，并在 `facet work declare` 与手机派单声明前应用到卡：`card.verificationCalibrations` 记录 `{revisionId,acceptanceGuide,...}`；每个 `kind:"llm-judged"` 验收项的 `rubric` MUST 追加一次 `[验收校准 <revisionId>] <acceptanceGuide>` 块（按 revisionId 幂等），其他验收项 MUST 保持原样；无账本或无校准时卡 MUST 逐字节不变。work 内核 MUST 校验 `verificationCalibrations` 形状（非空数组、每项非空 acceptanceGuide），并在结算时把校准标识与指南写入 evidence 与 ledger。

#### Scenario: 已应用校准追加到 llm-judged rubric 且不改确定性断言
- **WHEN** 账本存在已应用 verification-system 校准，用户用 `facet work declare` 声明含 `command-succeeds` 与 `llm-judged` 两项验收的卡
- **THEN** 卡上 `verificationCalibrations[0].revisionId` 为该修订；`llm-judged.rubric` 含原始标准与 `[验收校准 <id>] <guide>` 块（重复应用不重复追加）；`command-succeeds` 项不变

#### Scenario: 校准随结算写入 evidence/ledger
- **WHEN** 带 `verificationCalibrations` 的卡被 tick 结算
- **THEN** evidence 与 ledger 记录都含 `verificationCalibrations.calibrations[]`（revisionId 与 acceptanceGuide）；非法形状的卡在 declare 时抛 `INVALID_CARD`

### Requirement: 定时自迭代 tick 按策略节流并只自动应用白名单草稿

宿主 SHALL 提供 `runCapabilityLoopTick`：策略 `<root>/capability-loop-policy.json` 缺省或 `enabled:false` 时 MUST 返回 `action:"disabled"` 且不读 work book；非法策略 MUST 抛 `INVALID_LOOP_POLICY`。启用且到 `minIntervalMs` 节流点时 SHALL 读取 7 天闭环并调用 `autoApplyRevisions`，只自动处理 allowlist 子集；验证体系/需独立复核草稿 MUST 跳过；`dry-run` MUST NOT 改任何文件；自动决策 MUST 以 `method:"auto-policy"` 与策略 actor 审计。

#### Scenario: 策略停用不读库，启用后按节流自动应用白名单草稿
- **WHEN** 无策略文件执行 tick，以及写入 `enabled:true, allow:["recalibrate-cost"], by:"tide-drive"` 后连续两次调用（间隔小于与大于 minIntervalMs）
- **THEN** 首次 `action:"disabled"` 且 read 调用次数为 0；启用后首次 `action:"applied"`，recalibrate-cost 草稿落 manifest、账本 approval/application 的 method 为 `auto-policy`、actor 为 `tide-drive`，verification-system 草稿留在 draft 且 skipped 原因 `requires-independent-review`；未到间隔的调用 `action:"throttled"` 且不读库、不写新状态；状态文件记录 lastRunAt

#### Scenario: 非法策略失败闭锁
- **WHEN** 策略文件 JSON 损坏、schema 不符、allow 含非白名单动作或 enabled 但 allow 为空
- **THEN** tick 拒绝执行并抛 `INVALID_LOOP_POLICY`

### Requirement: 自迭代 tick 的 CLI 与巡检接线

CLI SHALL 提供 `facet capability tick`（支持 `--allow/--by/--dry-run/--min-interval/--policy-file/--state-file` 与工作簿选项，显式 `--allow` 一次性覆盖策略 allowlist）；`tide-drive` 巡检拍 SHALL best-effort 调用 `runCapabilityLoopTick`，失败只 warn 不中断本拍。

#### Scenario: CLI dry-run 与巡检查线
- **WHEN** 执行 `facet capability tick --allow recalibrate-cost --by cli-smoke --dry-run`，并检查 `scripts/tide-drive.mjs`
- **THEN** CLI 返回 0 并输出 `action:"dry-run"`、`policy.allow`/`policy.by` 覆盖值与 `autoApply.dryRun:true`，不写状态文件；`tide-drive` 源码含 `runCapabilityLoopTick` best-effort 调用、自迭代结果打印与只 warn 的失败路径