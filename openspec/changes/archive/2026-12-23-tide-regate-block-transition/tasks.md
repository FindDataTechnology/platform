# 任务：tide-regate-block-transition

- [ ] 1.1 regate block → ready→blocked 转换（复用 completeTask 的转换段/抽公共函数）+ merge 豁免 + 幂等 + 单测（正例 block 转换、负例 unknown 不动、负例 merge 豁免、负例已 blocked no-op）
- [ ] 1.2 inspect heal：存量 ready+最新判词 block 的非 merge 卡一次性转 blocked（判据与 1.1 同源）
- [ ] 2.1 审核
- [ ] 3.1 验证：真台账复跑——19 张存量里非 merge 的进入 blocked，rework 轮能看到它们
