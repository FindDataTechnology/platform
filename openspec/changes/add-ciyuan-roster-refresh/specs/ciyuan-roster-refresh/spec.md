## Purpose

规定壹座模型名册的**刷新节奏与失败语义**，让名册能追上词元的 `models.serving`，
同时不破坏既有两条纪律：**探到才算 serving**（不拿快照直接当名册）、**只增不删**
（刷新不得让用户手里能选的模型变少）。

本 spec 不定义快照字段语义（那在 `openspec/specs/ciyuan-capability-endpoint/spec.md`），
也不改探测与合并的实现（`planSyncProbeSet` / `classifyModels` / `reconcileRoster`）。

## ADDED Requirements

### Requirement: 名册刷新 MUST 经过探测，不得直接采用快照

`models.serving` 只承诺「此刻大概率能被路由到」，不是「调用一定成功」。刷新 SHALL 沿用
既有管线：快照决定探测集合 → 逐个探测 → 只把 `status == "serving"` 的 id 追加进名册。
MUST NOT 仅因某个 id 出现在 `serving` 里就把它写入名册。

#### Scenario: 快照说可服务但探测失败

- **WHEN** 某 id 在 `serving` 里，但 1-token 探测返回未授权或错误
- **THEN** 该 id SHALL NOT 被追加进名册
- **THEN** 既有名册 MUST 保持原样（不得因这一条删除任何已有条目）

#### Scenario: 快照不可用

- **WHEN** `GET /v1/ciyuan/capabilities` 超时、返回非 2xx 或形状不符
- **THEN** 刷新 SHALL 以「本轮无结果」结束，名册与 `discovery` MUST 保持上一轮的值
- **THEN** 它 MUST NOT 把名册清空、也 MUST NOT 用空快照去裁剪集合

### Requirement: 刷新 MUST NOT 缩减名册

名册是用户可见的选项集合，且可能包含运营手工加入的条目。刷新 SHALL 只追加与升级元数据，
MUST NOT 因「不在本次 serving 里」而移除条目。

#### Scenario: 某模型从 serving 消失

- **WHEN** 上一轮名册里有 20 个模型，本轮 `serving` 只剩 15 个
- **THEN** 名册 SHALL 仍有 20 个条目
- **THEN** 那 5 个不再 serving 的条目由 `discovery` 状态标记为不可用，由界面呈现
  （删除是运营动作，不是刷新动作）

#### Scenario: 手工加入的条目

- **WHEN** 运营在名册里手动添加过一个不在 `serving` 里的模型
- **THEN** 刷新 MUST NOT 移除它

### Requirement: 刷新频率 MUST 可配置且有上限

刷新会向上游发起与 `serving` 数量同阶的 1-token 请求，因此节奏 MUST 是一个显式配置，
默认 MUST NOT 高于「每小时一次」，并 SHOULD 默认每日一次。刷新 MUST 串行——上一轮未结束时
本轮 MUST NOT 并发启动（复用 `syncInFlight` 语义）。

#### Scenario: 上一轮仍在跑

- **WHEN** 定时器到点而上一次刷新尚未结束
- **THEN** 本轮 SHALL 跳过，并留下一条可检索的日志
- **THEN** 它 MUST NOT 并发写名册存储（两个写者会互相覆盖）

#### Scenario: 关闭开关

- **WHEN** 配置把节奏设为关闭（或等价空值）
- **THEN** 系统 SHALL 只保留手工同步路径，且不产生任何周期性上游请求

### Requirement: 探测年龄 MUST 可见

`discovery` 里每个条目的 `probedAt` 是那次判定的时刻，而判定会过期：名册与状态都可能几十天没重探。
消费方 SHALL 把「上次探测多久以前」显示在模型页上，且当它超过 7 天时 MUST 以「陈旧」形态呈现，
MUST NOT 把陈旧判定渲染成与今天判定无差别。

#### Scenario: 状态是 43 天前的

- **WHEN** 名册里所有条目的 `probedAt` 都早于 7 天
- **THEN** 模型页 SHALL 显示「上次探测 N 天前」并标注为陈旧
- **THEN** 它 MUST NOT 让「serving」看起来像是今天的实测结论

#### Scenario: 有条目不可用

- **WHEN** 名册里存在 `status != "serving"` 的条目
- **THEN** 同一处摘要 SHALL 给出不可用的条数
- **THEN** 它 MUST NOT 因为摘要存在而隐藏逐条的徽标

#### Scenario: 从未探测过

- **WHEN** `discovery` 为空或没有任何 `probedAt`
- **THEN** 摘要 SHALL 显示「从未探测」，而不是「0 天前」
