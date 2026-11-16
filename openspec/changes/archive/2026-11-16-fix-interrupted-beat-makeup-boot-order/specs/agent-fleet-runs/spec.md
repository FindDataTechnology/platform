## ADDED Requirements

### Requirement: 载入前的打断补拍裁决 SHALL 延后，不得以「无该岗位」作答

打断补拍的裁决需要任务表已载入。当裁决在任务引擎载入**之前**被请求时，实现 SHALL 把该请求
按 run 挂起并报告「待裁决」（deferred），SHALL NOT 以 `no-task` 作答；挂起项 SHALL 在任务
引擎载入后统一裁决一次，且逐档（补拍／无该岗位／超出容差窗／杀开关）产出计数并留痕。

理由：「输入还没准备好」与「没有这个岗位」是两种处置完全相反的结论——前者要等、后者是终局。
让它们共用一个判决词时，日志上唯一的那行（`not made up (no-task)`）读起来像「本来就没活干」，
而实际上岗位就在那里。2026-11-15 实测：启动清扫早于 `initCron`，判定拿到空任务表 ⇒ 全部
`no-task`，且清扫随即关闭 header ⇒ 每小时那轮不再看到它们，补拍整条路径从未生效。

#### Scenario: 载入前请求裁决

- **WHEN** 账本清扫在任务引擎载入前判定某次 cron 来源的回合被打断，并请求补拍裁决
- **THEN** 裁决 SHALL 返回 deferred 并挂起该 run，SHALL NOT 返回 no-task

#### Scenario: 载入后统一裁决

- **WHEN** 任务引擎载入完成，存在挂起的打断裁决请求，且对应岗位存在、未暂停、节拍仍在容差窗内
- **THEN** 该岗位 SHALL 进入一次补拍（补跑标记在案），drain SHALL 报出 makeup 计数

#### Scenario: 挂起项不得把「没活干」翻成补拍

- **WHEN** 挂起请求对应的岗位已暂停、或不存在、或其节拍已超出容差窗
- **THEN** 载入后裁决 SHALL 分别给出 no-task / no-task / outside-tolerance，SHALL NOT 补拍

#### Scenario: 下一个槽位马上就到时不补拍

- **WHEN** 挂起项对应的岗位存在、未暂停、节拍在容差窗内，但它的**下一个计划槽位**距现在不足一次补跑的时长（缺省 10 分钟，`PLATFORM_CRON_MAKEUP_SUPERSEDE_MIN` 可调）
- **THEN** 裁决 SHALL 给出 superseded 且 SHALL NOT 触发补跑、SHALL NOT 打补跑标记（补出来的那一轮会当场被即将到来的常规轮覆盖，只多花一份预算）

2026-11-15 实证：`m_1792910486604_bbkafz` 的补跑 12:13:07 起跑、常规轮 12:17:28 起跑，
同一岗位 261 秒内跑两遍，补跑报告当场被下一轮覆盖。

#### Scenario: 重复 drain 不重复补拍

- **WHEN** 同一批挂起项被裁决过一次后再次 drain
- **THEN** SHALL 不产生任何新的补拍
