# Design: tide-harness-accounting-per-card

## D1 记账域 = 卡的真实执行 harness

预算表 `session_budget.agent` 的语义是「这次会话消耗了谁的额度」。卡最终在哪个
harness 上跑（taskHarness 解析结果）才是事实；轮级 `resolvedHarnessName` 只是
「本拍启动时的候选默认」。把轮级值写进 agent 列会让 doubao 的窗口被不存在的消耗
打满、claude 的空闲窗口无人认领——两侧都错。

## D2 顺序调整

taskHarness 的解析（含 rolePref/tiering）上移到 admit 之前（同一 per-task 循环内），
admit 消费它。model 解析（:3255-3266）已经在 dispatch 前做同样的事——把 harness
解析也上移不引入新语义。

## D3 harnessForRound 的翻转

翻转本意是「doubao 窗满时把整轮导向 claude」；逐拍翻转的代价是记账抖动。
改为：doubao 窗满 → 选中 claude（并保持，直到 doubao 窗回落到阈值以下——用
时间戳判断窗口滚动，而不是每拍重算 clLive<8 的震荡条件）。perHarness 并发上限
由 admit 的 caps 自然执行，无需 harnessForRound 再插一档。

## D4 steward 硬编码

:925 的三目是 add-harness-tiering 之前的历史遗留；rolePrefs 配置面已把
steward=claude+fable。删除三目，steward 与其他卡同路。

## D5 风险

轮级 harness 仍决定「没有卡级信息时」的兜底与头部日志；行为兼容。唯一行为变化
是记账更准（可能让 doubao 窗口看起来更空、claude 更满——这正是真实分布）。
