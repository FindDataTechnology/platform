# cron-module — 会话轮换与上下文累积的读数

## ADDED Requirements

### Requirement: 轮换效果与累积人口必须能由一条只读读数复算

系统 SHALL 提供一个只读读数（`scripts/cron-session-metrics.mjs`），一次给出**三项必须一起读**的量，
使「轮换在防什么、它防的事有没有人口」这个问题不依赖任何人的一次性手工探针：

1. **会话长度分布**——每个 session 的 cron 回合数（p50/p90/max 与分桶直方）；
2. **会话内累积斜率**——`(末轮 - 首轮) / (轮数 - 1)` 的分位，SHALL 允许为负；
3. **到线人口**——多轮会话里峰值达到轮换门槛与模型窗口的会话数。

口径 SHALL 固定为：高水位取 `member_turn_events.usage_input_max`（每请求 prompt 高水位，
与 `contextWindow` 可比的量），单步分量（`usage_input` / `usage_cached_input`）SHALL NOT 相加冒充
prompt；时间一律按 `started_at`（epoch 毫秒整数）。

读数 SHALL 点名数据覆盖（cell 数、可读行数、时间窗）与每一类跳过（无库 / 无表 / 无 store）；
读不到任何数据时 SHALL 以「判不出」退出（非零），SHALL NOT 报 0 条或 0%。

轮换归因 SHALL 按在役判定代码的**三条**路径分开计数（上一轮失败 / 上一轮溢出 / 阈值），
并把事后数据解释不了的轮换**单列**；SHALL NOT 把它并进任何一档。

该读数 SHALL NOT 给出红绿判定：它量的是人口与斜率，判定归具体 change 的解锁条件。

#### Scenario: 三项一起给出，并点名覆盖与窗口

- **WHEN** 对一个含多个 cell 的根目录运行读数
- **THEN** 输出含会话长度分布、会话内累积斜率、到线人口三节
- **AND** 同时点名 cell 总数、可读行数、时间窗起止，以及无库 / 无表 / 无 store 各多少

#### Scenario: 读不到数据时判不出，不报 0

- **WHEN** 根目录下没有任何可读的 `member_turn_events` 或 `jobs.json`
- **THEN** 命令以非零退出并说明「判不出」及各类跳过计数
- **AND** SHALL NOT 输出「0 个会话」「0 轮」这类会被读成「测过了、确实是空的」的读数

#### Scenario: 到线人口的分母只算多轮会话

- **WHEN** 统计峰值达到门槛的会话数
- **THEN** 分母只包含回合数 ≥2 的会话
- **AND** 单轮会话只进长度分布，SHALL NOT 进到线人口的分母（否则占比被稀释成「看起来没事」）

#### Scenario: 累积斜率为负时如实报负

- **WHEN** 某会话的末轮高水位低于首轮
- **THEN** 该会话的斜率计入样本且为负值
- **AND** SHALL NOT 抹成 0（抹零会让「不累积」看起来像「缓慢累积」，两者对轮换的结论相反）

#### Scenario: 轮换归因三条路径分开、解释不了的单列

- **WHEN** 归因一批带 `sessionRotated` 的执行行
- **THEN** 计数分别落到「上一轮失败」「上一轮溢出」「阈值」「首行」四档
- **AND** 上一轮成功而闸判不用换、却仍发生轮换的行 SHALL 计入「解释不了」并附样例 job 名，
  而 SHALL NOT 被并进「上一轮失败」或「阈值」

#### Scenario: 分母是执行行，不是任务数也不是全部历史行

- **WHEN** 计算轮换率
- **THEN** 分子分母都只数 `kind === "execution"` 的行
- **AND** `missed` / `skipped` 行 SHALL NOT 参与（降载记账与跳过不是回合，没有轮换语义）

#### Scenario: 不出红绿

- **WHEN** 读数的任何一节出现「看起来不妙」的数字
- **THEN** 命令仍以 0 退出并只打印事实
- **AND** SHALL NOT 以退出码表达判断（该判断属于具体 change 的解锁条件，不属于这个读数）
