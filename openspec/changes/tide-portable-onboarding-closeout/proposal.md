---
story: none
story_exempt_reason: "纯工具/测试基建：tpo 收口（已完成的卡 batch regate 入账 + 解除跨卡阻塞 scripts/tide.test.mjs 版本钉）——机制面"
---
# Proposal: tide-portable-onboarding-closeout

## Why（2026-12-12 09:40，b7 账本巡检 + 我复核）

`tide-portable-onboarding`（tpo）波 `backlog-1797023230557-zn8ftr` 05:20 关闭后，
14 张卡留在台账（offered 7 / queued 7），只有 1.1/1.2 在 08:30 的 regate 里转 done。
但 tasks.md 实测：**11 张已 [x]**（1.1/1.2/2.1/2.2/3.1/3.2/3.3/4.1/5.1/6.1/6.2），
只剩 **3 张真未做**（3.4 /api/mypacks、3.5 实例 pack dashboard 真装、5.2 环境门）。

两个真问题：
1. **已完成卡没入账**：reground gate 不追认 12-11 的旧交付（在旧分支 commits 里），
   台账停留在 offered/queued；
2. **跨卡阻塞**：`scripts/tide.test.mjs:442-445` 钉 manifest 1.5.0 + 五个技能，1.1 升
   1.6.0/六技能后该测试红（25/24 pass/1 fail），而它不在任何卡的 files[] 里——
   tpo 的 5.1（`openspec validate + 受影响测试全绿`）因此**永远勾不上**。

## What Changes

1. 对 11 张已完成卡（1.1/1.2/2.1/2.2/3.1/3.2/3.3/4.1/5.1/6.1/6.2）在台账层面
   batch regate 入 done（真判据：各卡的 acceptance 逐个跑；tasks.md 的 [x] 只是线索）。
2. 新卡 7.1（本 change 的 implement 卡）：修 `scripts/tide.test.mjs`——版本断言改 1.6.0、
   `onDisk` 补 `tide-onboard`、标题 five→six；这是 tpo 5.1 解除阻塞的唯一途径。
3. 3.4/3.5/5.2 保持不动（真未做/环境门），留在 tpo 自己的背上。

## 判据

- 11 张已完成的卡 regate 后 done（真判据逐条 pass）。
- 7.1 合入后 `node --test scripts/tide.test.mjs` 全绿，tpo 5.1 可勾。
- 3.4/3.5/5.2 三张仍欠（不冒充收口）。
