## ADDED Requirements

### Requirement: 早停回合的收尾补数在所有执行车道一致，且任何跳过都留痕

回合因「跑不完」而早停（压缩风暴或预算软停）时，收尾补数 SHALL 在**所有执行车道**按同一判据执行；任一车道缺少该接线 SHALL 视为不满足本要求。

- 判据 SHALL 原样复用 `shouldSalvageReport`：舰队回合 ∧ `reported !== true` ∧ 未被中断。SHALL NOT 为任一车道新增第二套判据。
- worker 池车道 SHALL 在**回合结算为 rejection**（早停的收口方式）时执行与串行链相同的补数：先判据、再向同一子会话追加一次收尾询问，并把结果记进 `detail.wrapUp`（`ok` / `chars`）。仅在「运行时回了错误答案」那条路径补数、而 rejection 路径不补，SHALL 视为不满足本要求（2026-11-14 实证：131 条软停轮里 `wrapUp` 只出现 1 次，且那一行走串行链；其中 65 条 `reported:false` 的回合有 64 条从未被询问）。
- 收尾询问的预算 SHALL 取自该回合让出的剩余预算（`budgetMs - elapsedMs`，钳制在 [15 秒, 240 秒]）；无从计算时 SHALL 取 240 秒。软停省下的预算 SHALL NOT 被收尾询问按固定值超额占用。
- 补数被跳过时，detail SHALL 记录 `salvageSkipped`（含 `isFleet` / `interrupted` / `pressure` / `softStop` / `reported` 五个事实）。补数已执行时 SHALL 记录 `wrapUp`。两者至少出现其一——因早停而失败的舰队回合 SHALL NOT 在 detail 里既无 `wrapUp` 也无 `salvageSkipped`（静默形态无从归因，本要求正是由该形态逼出）。
- 收尾询问自己创建的回合收集器 SHALL 在任何退出路径上被结算：发送失败（会话刚被取消，是软停的常态）SHALL NOT 留下与 `WRAPUP_TIMEOUT_MS` 等长的悬挂定时器。
- 收尾 SHALL NOT 改变回合结论：回合仍记 failed。

#### Scenario: worker 车道的软停回合被询问且结果落账

- **WHEN** 一轮舰队回合跑在 worker 池车道上、在预算软停点被原生取消、且该回合未交过 `report_status`
- **THEN** 结算 detail 含 `budgetSoftStop: true` 与 `wrapUp`（`ok` 为布尔、`chars` 为补到的字符数）
- **AND** 该轮结论仍为 failed

#### Scenario: 已交报告的软停回合不被追问

- **WHEN** 软停发生时该回合已经调用过 `report_status`（`reported: true`）
- **THEN** 不追加收尾询问，detail 含 `salvageSkipped.reported: true`

#### Scenario: 中断的回合不补但说明原因

- **WHEN** 回合因运行时中断（重启/所有者中止）结束，且 detail 带早停标记
- **THEN** 不追加收尾询问
- **AND** detail 含 `salvageSkipped.interrupted: true`

#### Scenario: 收尾不吃掉省下的两倍预算

- **WHEN** 600 秒预算的回合在 480 秒软停，`budgetMs - elapsedMs = 120 秒`
- **THEN** 收尾询问的预算为 120 秒，而不是固定的 240 秒

#### Scenario: 发送失败不悬挂

- **WHEN** 收尾询问的 `prompt` 立刻抛错（会话已被取消）
- **THEN** 调用方拿到 null 结果，且不再有该收尾的回合定时器存活（进程不会为一个已放弃的询问多活 `WRAPUP_TIMEOUT_MS`）
