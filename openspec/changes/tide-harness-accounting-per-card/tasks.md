# 任务：tide-harness-accounting-per-card

- [x] 1.1 taskHarness 解析上移 + admit 按卡级记账（agent/caps 逐卡）+ 单测（正例：doubao 窗满时 claude 卡通过；负例：无声明卡沿用兜底）— 验证：`node --test test/tide-harness-accounting.test.mjs` 2/2 pass（红绿对照：暂回轮级记账 ⇒ 声明 claude 卡被 doubao 窗拒 `max-new-per-hour-for-harness`，恢复后 claude 记账通过）；`node --test test/tide-budget-enforcement.test.mjs` 3/3 pass
- [ ] 1.2 harnessForRound 稳态选择（窗口滚动判据替代 clLive<8 硬编码）+ steward 删硬编码 doubao + 单测
- [ ] 2.1 审核
- [ ] 3.1 验证：真台账复跑（声明 claude 的 offered 卡在 doubao 窗满时成功 admit）
