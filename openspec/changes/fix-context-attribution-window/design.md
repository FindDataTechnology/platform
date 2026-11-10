## Context

上下文压力（compaction 风暴 / 单轮塞满）是当前最大的一类舰队失败。系统已经有归因设计（`attributionFor` / `fillContextCause`），但它是**消费端先行**的：两侧各自要求「上一轮的用量」和「本轮撞到的窗口」，而生产侧从没把窗口写进 detail。结果是一段永远走不到的分支。

本次修复不新增判定逻辑，只把三处丢失的事实接回去，并把口径固定成条文。

## Goals / Non-Goals

- **Goal**：压力失败的 `detail` 能回答「撞的是历史积累还是单轮过大」。
- **Goal**：两条执行车道（串行链 / worker 池）落同形的 detail。
- **Non-Goal**：不改阈值。0.7 的 `PRIOR_CACHE_RATIO_FOR_ACCUMULATION` 与压缩阈值都不动——这次修的是「读不到」，不是「判得不准」。
- **Non-Goal**：不回填存量。那 106 行的窗口从未被记录，回填等于编造。

## D1 · 窗口只写运行时报的，不默认（absent stays absent）

`contextWindow` 有三个可能的来源：运行时事件 `request/context`、成员声明的预算、模型目录。只有第一个是**这一回合真实撞到的**。

**裁决：只写运行时上报的窗口；不报就不写。**

- **理由**：归因的结论是「上一轮占了窗口的 X%」。分母若不是这一轮的真实窗口，比例就是个无意义的数——而它会被当成结论读。用一个目录默认值凑出「0.93，历史积累」比沉默更糟。
- **可验证性**：`Number.isFinite(contextWindow) && contextWindow > 0` 是单一判据，三个调用点同一行；非正数与 NaN 都当「没报」。
- **否决**：拿成员声明的上下文上限当分母。声明是策略，不是事实；两者相等只是巧合。

## D2 · 两条车道必须同形（worker 不得比串行链更沉默）

串行链的 catch 一直保留 `e.detail`；worker 的 catch 只回传 `error`/`interrupted`。这不是设计取舍，是遗漏——同一份 `timeoutError` 造出来的对象，一条车道读、一条车道扔。

**裁决：worker 的拒绝结算原样转发 `e.detail`，缺什么就不带什么。**

- **理由**：worker 池承载大部分流量。它沉默，等于大多数失败在台账里是匿名的，而「匿名失败」与「干净失败」在读数上不可分。
- **否决**：在 worker 侧重新构造 detail（再调一次 `contextPressureDetail`）。那需要 `compactions` 等本就在错误对象上的事实，重建必然走样；转发才是同一个事实只有一份。

## D3 · 「上一轮」= 最近一行**有用量的**行，不是最近一行

`fillContextCause` 原本取 `ORDER BY id DESC LIMIT 1`，注释写的是「当前行还没插入，所以最近一行就是上一轮」。这个推理在正常情况下成立，在失败风暴里不成立：连续的压力失败行 `usage_input`/`usage_cached_input`/`usage_output` 三列全 NULL（实测抽样确认）。

**裁决：取最近一行有可用用量的记录（`usage_cached_input IS NOT NULL` 或 `usage_input > 0`）。**

- **理由**：问题问的是「窗口是怎么被填满的」，答案只能来自真正报过量的回合。跳过没用量的行不是推测，是换一个能回答问题的证人。
- **诚实性**：`priorBasis` 已区分 `cache` / `input`，读数能看见用的是哪个数；跳过多少行不写进 detail，避免把「隔了几轮」伪装成结论。
- **否决**：把没用量的行当 0 处理。那会稳定产出 `single_round_too_large`，把「不知道」写成「单轮太大」。

## 顺序与回滚

三处改动彼此独立，可单独回滚；合并回滚用 `git revert b4c5cc2c8`。无数据迁移、无计费列变动，回滚只需重启进程。
