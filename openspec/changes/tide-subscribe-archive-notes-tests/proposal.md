---
stories: [us-tide-subscribe-not-poll, us-tide-archive-when-done, us-tide-notes-evidence-hygiene]
---

# Proposal: tide-subscribe-archive-notes-tests — 三条已实现机制的回归测试补齐

## Stories

- us-tide-subscribe-not-poll
- us-tide-archive-when-done
- us-tide-notes-evidence-hygiene


> 背景：tide.yaml v15 里这三条故事已入册（机制都已实现），但**没有任何回归测试**
> ——蓝图「实现」线（tide-blueprint-evidence）无法给它们绑场景证据，故事永远
> 停在 ready。本 change 为每条故事补至少一个真实路径的测试。

## Why

1. `us-tide-subscribe-not-poll`：watch --follow 已实现（tide.mjs watch），事件游标
   语义（不丢不重、断线续传）无回归测试——今晚多次作为值守主通道使用，全靠人工观察。
2. `us-tide-archive-when-done`：archive-sweep 已在 launcher 每 10 分钟跑，判定
   「卡全终态 + strict 过 → 归档」无测试——归档错了会销毁 change 目录，风险面大。
3. `us-tide-notes-evidence-hygiene`：verify 笔记收敛机制存在（每卡同步落 notes/），
   「同卡同轮不重复」无测试。

## What

三条卡各补一个测试文件（node --test，fixture 独立）：

- `scripts/test-tide-watch-cursor.mjs`：构造两批事件，验证 watch --since 游标语义
  （事件递增流出、--since 边界不丢不重；负例：游标落在事件之间时向前不向后）。
- `scripts/test-archive-sweep-gate.mjs`：构造 change 目录 + 台账（全终态/strict 过
  两条件各缺一项），验证归档判定与负例 reason；确认备份先于移动。
- `scripts/test-verify-notes-hygiene.mjs`：构造同卡两轮 verify 笔记，验证「同内容
  不重复落盘、每份笔记对应 gate 事件」判定。

并写 `acceptance.yaml`：三故事各绑 A1 到对应测试（story-evidence-binding 契约）。

## 验收

- 三个测试全绿且**负例真红**（每个测试至少一条断言在构造的坏输入上失败——先证
  判据有区分度）。
- `node scripts/check-product-blueprint.mjs --strict` 过；上三条故事的 links.changes
  含本 change（双侧）。
