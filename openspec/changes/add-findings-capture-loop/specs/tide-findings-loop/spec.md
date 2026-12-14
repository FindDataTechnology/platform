# tide-findings-loop — spec delta

## ADDED Requirements

### Requirement: 归档前把 change 的分级 findings 采集进改进箱

`tide-archive-sweep` 在归档每个候选 change 前 SHALL 采集其台账 findings：`wave_reviews`
中 block 判词的 reasons 每项一条、失败的 `task.gate` 检查每条、`task.escalated` 每次一条。
采集结果经分级后 SHALL 以 `wave_events`（`wave_id='drive'`、`kind='drive.improvement_findings'`）
每个 change 至多写一条事件，detail 含 `changeId` 与 `findings[]`。同 change 已有事件不重复写；
findings 为空不写；采集异常只告警，MUST NOT 阻断归档；report-only SHALL 只打印不写。

#### Scenario: block 判词与失败 gate 检查被分级入箱
- **WHEN** 某待归档 change 的 `wave_reviews` 有 `verdict='block'` 且 reasons 非空，且 `task.gate` 有失败检查
- **THEN** archive-sweep SHALL 写入一条 `drive.improvement_findings` 事件，findings 同时包含来源 `review` 与 `gate` 的条目，且每条 severity 属于 `blocker|should-fix|nit`

#### Scenario: 只有 pass 判词的 change 不写事件（负向对照）
- **WHEN** 某待归档 change 的 `wave_reviews` 全部为 `verdict='pass'` 且无失败 gate、无升级事件
- **THEN** archive-sweep SHALL NOT 写入 `drive.improvement_findings` 事件

#### Scenario: 同一 change 重复运行幂等
- **WHEN** 同一 `changeId` 已有一条 `drive.improvement_findings` 事件后再次运行 archive-sweep
- **THEN** SHALL NOT 产生第二条同 `changeId` 的事件

#### Scenario: 采集失败不阻断归档
- **WHEN** 采集过程中台账查询抛错
- **THEN** archive-sweep SHALL 打印警告并继续该 change 的归档流程，归档结果不受影响

#### Scenario: report-only 只打印
- **WHEN** 以 report-only 模式（未带 `--apply`）运行且有可采集 findings
- **THEN** SHALL 打印将采集的 change 与条数，且 SHALL NOT 写任何 `wave_events` 行

### Requirement: findings 分级与开放集计算为无副作用纯函数

findings 的分级与开闭计算 SHALL 以 `scripts/lib/findings-loop.mjs` 的纯函数实现：
`classifyFinding(text,{source})` 分级归类；`captureFindings({changeId,reviews,gateFailures,escalations})`
归一化指纹、去重、按时间降序截断至 20 条；`openFindings({inbox,consumed})` 返回未消费项。
三者 MUST NOT 执行 sqlite、网络或文件 IO，可被 `node --test` 零副作用覆盖。

#### Scenario: 前缀分级覆盖真实判词形态
- **WHEN** 输入 `"BLOCK1 无CI: git ls-remote ... 空"`、`"MUST1 验证链未到真判定环"`、`"SHOULD FIX 补负例"`、`"NIT 文案"`
- **THEN** 依次返回 severity `blocker`、`blocker`、`should-fix`、`nit`

#### Scenario: 无前缀按来源给默认级
- **WHEN** 输入无前缀文本且 source 分别为 `gate` 与 `review`
- **THEN** 分别返回 `blocker` 与 `should-fix`

#### Scenario: 同一缺口的易变 token 版本去重
- **WHEN** 两条理由文本仅 sha（`9429029965`）与时间戳（`1797138727859`）不同
- **THEN** `captureFindings` 返回的同 change findings 中该条只出现一次

#### Scenario: 已消费指纹不进开放集（负向对照）
- **WHEN** 改进箱含指纹 `abc123`，消费事件也含 `abc123`
- **THEN** `openFindings` 的结果 MUST NOT 包含 `abc123`

#### Scenario: 超过上限截断保留最新
- **WHEN** 同一 change 采集到 25 条 findings
- **THEN** 返回 20 条，且按 `at` 降序保留最新的 20 条

### Requirement: drive 建议通道合并未消费 findings

`tide drive` 的每一非 dry-run 轮 SHALL 读取改进箱中各 change 的最新采集事件与全部消费事件，
把未消费 findings（severity 排序、最多 20 条）并入 `drive.proposal_suggestions` 的
`detail.findings`，与 `gaps` 并列；`gaps` 与 findings 指纹序列均未变时 SHALL NOT 写新事件。
`--json` 输出 SHALL 含 `suggestions.findings`；`--dry-run` SHALL 只打印不写事件。

#### Scenario: 新 findings 并入建议事件
- **WHEN** 改进箱存在未消费 finding，且上一条 `drive.proposal_suggestions` 的 findings 不含该指纹
- **THEN** drive SHALL 写入一条建议事件，detail.findings 含该 finding 的指纹与 severity，并打印人类可读行

#### Scenario: 未变化时不写事件（幂等）
- **WHEN** 本轮 gaps 与 findings 指纹序列均与上一条建议事件相同
- **THEN** drive SHALL NOT 写入新事件

#### Scenario: 消费后下一轮建议剔除
- **WHEN** 某指纹已被 `tide findings consume` 标记
- **THEN** 下一轮 `drive.proposal_suggestions` 的 detail.findings MUST NOT 再含该指纹

#### Scenario: dry-run 只打印不落账
- **WHEN** `tide drive --dry-run` 且存在未消费 findings
- **THEN** drive 打印将并入的建议清单，且 SHALL NOT 写入任何 `wave_events` 行

### Requirement: findings 消费留痕

`tide findings consume <fingerprint> --change <id>` SHALL 写入 `drive.findings_consumed`
事件（detail 含 fingerprint 与 consumedBy）；重复消费同一指纹 SHALL 返回 1 且不重复写；
指纹不在开放清单 SHALL 返回 2 且不写事件。

#### Scenario: 未知指纹消费拒绝
- **WHEN** `tide findings consume deadbeef --change foo` 且 `deadbeef` 不在开放清单
- **THEN** 命令 SHALL 以退出码 2 结束，且 SHALL NOT 写入 `drive.findings_consumed` 事件

#### Scenario: 重复消费幂等
- **WHEN** 同一 fingerprint 已被 `drive.findings_consumed` 记录后再次 consume
- **THEN** 命令 SHALL 以退出码 1 结束，且事件行数不增加
