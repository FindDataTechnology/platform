# Design: tide-regate-block-transition

## D1 为什么不是让 rework 读「ready+block 判词」

rework 的触发集合扩张会让「ready 但判词旧」的卡在树未变时反复被 rework——
正是 blocked-reclaim-guard 刚关掉的环路（树未变护栏判的是 blocked 状态）。
判词与状态必须一致：block 判词 → blocked 状态，让 guard/escalate/streak 全部
在同一事实上工作。

## D2 merge 卡为什么豁免

merge 卡的 block 是「admission 摘要未完」（缺 review/verify 段），steward 轮按
`admitOk+mergeDue` 收它，转 blocked 会把它从 steward 面偷走。这与
blocked-reclaim-guard 里 merge placeholder 的豁免同源（同一条边界两处一致）。

## D3 幂等与 streak

已 blocked 卡重复 regate block：转换 no-op、事件照写——verdict-idempotency 的
streak 数器吃的是事件不是状态。gate_settled 写成版本与 completeTask 逐字一致，
下游（admit 的 evidenceRef.gateVerdict）零改动。
