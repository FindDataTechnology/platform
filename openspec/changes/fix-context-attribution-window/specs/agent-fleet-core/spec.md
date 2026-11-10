## ADDED Requirements

### Requirement: 上下文压力失败必须自证原因且不得匿名落库

凡回合因上下文压力失败（压缩次数达阈值或运行时明确报溢出），系统 SHALL 在该回合结果事件的 `detail` 中记录：命中的形态、压缩次数、以及**运行时上报的该回合窗口**（`contextWindow`）。运行时未上报窗口时 SHALL NOT 写入该键，MUST NOT 以目录值、成员声明或历史值代替——分母不是这一回合的真实窗口时，所得比例不得作为结论发布。

「历史积累」与「单轮过大」的判定 SHALL 依据该岗位**最近一行有可用用量的回合**计算，MUST NOT 取字面最近一行——连续的压力失败不携带用量，把这类行当作「空回合」的证据会把「不知道」写成「单轮太大」。

回合失败的归因 SHALL 在全部执行车道上同形落库：同一失败在一处带有 `contextPressure` / `compactions` / `contextWindow` 时，另一处 MUST NOT 落成无 `detail` 的匿名行。

#### Scenario: 早停与超时都带上撞到的窗口

- **WHEN** 一个回合因压缩次数达阈值被早停，且运行时曾上报该回合窗口为 128000
- **THEN** 该回合事件的 `detail` 含 `contextPressure: true`、压缩次数与 `contextWindow: 128000`，且 `cause` 与 `priorCacheRatio` 一并给出

#### Scenario: 运行时不报窗口就不写

- **WHEN** 回合因压力失败，而运行时从未上报窗口（或上报非正数）
- **THEN** `detail` 不含 `contextWindow`，也不产出 `cause` 与 `priorCacheRatio`；其余归因字段（压缩次数、形态、是否已报数）照常记录

#### Scenario: 失败风暴中仍能找到有用的上一轮

- **WHEN** 某岗位连续多个压力失败回合都不携带用量，而这些失败之前有一个上报了用量的正常回合
- **THEN** 归因按那个有用量的回合计算比例，并写明比例取自缓存读数还是输入用量

#### Scenario: 两条执行车道落同形的失败记录

- **WHEN** 同一种压力失败分别发生在串行链与 worker 池上
- **THEN** 两条车道写出的 `detail` 形状一致（压力标记、压缩次数、窗口），不存在只有一处能读出原因的失败
