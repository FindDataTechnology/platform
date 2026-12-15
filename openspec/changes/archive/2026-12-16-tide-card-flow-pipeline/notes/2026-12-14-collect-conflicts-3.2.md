# 3.2 收编冲突记录（finddata-40，2026-12-14 深夜）

3.2 交付（0eaaac083：parseSegmentPermits/validateSegmentPermits/admitBySegment/
planSegmentAdmission/segmentOfLaunch/formatSegmentPermits + 启动 fail-loud + 段门）
在 main 上**逐件冲突**：

1. main 已有同语义内核的另一半（SEGMENTS/DEFAULT_SEGMENT_PERMITS/legacyAdmit/
   flowAdmit/flowRollbackConfig，card-flow 4.1 回滚段）。交付版是「整函数替换」，
   直接收编会覆盖回滚开关逻辑。
2. 交付的 drive 树**早于** main 的 plan-gap sweep（19:10 12-13 才加）与急救窗口
   （rescues 绕过池上限）——交付版没有 rescues/planGaps 概念。段门若套上 main 的
   rescues，语义未定义（急救 launch 吃不吃段 permit？）。
3. 交付测试的 fixtures 是**旧台账 schema**（无 change_id 列于 wave_reviews、
   无 updated_at/priority/card 列于 task_ledger），补列才能跑；补完后 33/40 绿，
   余 7 红的根因是 2（验收要求 `→ c (pool, segment=implement)`，main 的行动计划
   在 rescues 之后才有 planned 概念）。

**决定**：单件偷渡（parse/validate 两函数）无意义——段门的价值在「round 分配」，
而 round 分配正是与 rescues 冲突处。故整体回退，立等：
- rescues 豁免段 permit（机制健康动作，与 rework/steward 同类）——需在 spec 里写明；
- 段门套在 ordinary.slice 上、rescues 原样前置；
- 317 行测试的 fixtures 升级到现 schema。

下一轮由实施岗按上述三条重做（本文件即设计输入）。
