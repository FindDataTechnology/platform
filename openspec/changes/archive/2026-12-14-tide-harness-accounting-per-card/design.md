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

## D3 harnessForRound 重写：优先级序 + 逐 harness 余量

翻转本意是「doubao 窗满时把整轮导向 claude」，但现行判据 `clLive<8` 在 18 槽
稳态下（实测 clLive 10-16）**永不满足**——claude 分支从不触发，doubao 的 30/h
窗成了整个泵的硬上限（≈30 lane/h vs 18 槽×6-8min 回合需要的 ~150/h，利用率
~20%）。doubao 窗被翻台卡自己烧满后完全自锁（finddata-39 05:00）。

重写算法（明确规范，1.2 按此实施）：

1. 读 `~/.facet/harness.json` 的 `priority`（当前 ["claude","doubao"]）。
2. 按 priority 依次检查每个 harness：(a) 其小时窗余量 >0（`openedInWindow <
   perHarnessPerHour`，unlimited 视为恒有余量）；(b) 其并发未到 perHarness 上限。
3. 选第一个同时满足 (a)(b) 的 harness；都满 → 返回任一（admit 会拒，但空转
   至多一拍，且该情形本身是可观测的健康信号）。
4. 删除 `clLive<8` 与 `win>=28` 两个硬编码；「翻转」消失——路由是余量的纯函数，
   窗口滚动即自然恢复。

perHarness 并发上限由 admit 的 caps 自然执行，无需 harnessForRound 再插一档。

## D4 steward 硬编码

:925 的三目是 add-harness-tiering 之前的历史遗留；rolePrefs 配置面已把
steward=claude+fable。删除三目，steward 与其他卡同路。

## D5 风险

轮级 harness 仍决定「没有卡级信息时」的兜底与头部日志；行为兼容。唯一行为变化
是记账更准（可能让 doubao 窗口看起来更空、claude 更满——这正是真实分布）。
