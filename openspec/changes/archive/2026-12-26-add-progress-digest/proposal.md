---
stories: [us-board-is-usable]
---

# Proposal: add-progress-digest

## Why

用户 2026-12-13 深夜点破：「需要做一个方案，让人和 ai 都能很快的理解项目的进展，现在显然做的不太好」。

现状回答「进展如何」要拼 **5 个源**：`tide status`（队列机械面）、`tide blueprint list`（产品面）、reader 日志（判词流水）、dashboard 三面（要人主动去看）、MORNING-BRIEFING（224KB / 1637 行追加日志，没人读）。结果是：**有读数、没有一页结论**——人读不出「今天做成了什么、在做什么、卡在哪、该我拍什么」；AI 每次要跑 4+ 命令才能拼出全局，且各源之间口径不保证一致。

## What Changes

新增 **`tide digest`**：一条命令、四段、人 AI 同源输出。

```
进展 · 12-13 23:10
━━ 产品面 ━━  蓝图故事 verified 5/79 · 今日 14 卡交付 · 2 change 归档
━━ 在做什么 ━━ 7 卡：board-per-operator 3.1 verify · fix-ci 3.1 verify · …
━━ 卡在哪 ━━   17 卡：等 CI 判词 9 · acceptance 真欠 6 · 等外部 2
━━ 需拍板 ━━   ① cheap-7 六次事故→加盘否  ② 商汤余额充值否
```

- **四段=四种问题**：产品面（verified 比/今日交付/归档数）· 在做什么（running 按 change+卡归组）· 卡在哪（blocked/ready 按**缺失项归类**，不是按 change 罗列）· 需拍板（读 `decisions.md`）。
- **人 AI 同源**：默认人读版 ≤30 行；`--json` 输出同构建器的结构化四段，AI 直接消费。
- **零新增数据源**：`task_ledger / task_events / wave_reviews`（已有）+ `tide-blueprint.mjs` 的 `buildBoard`（已有，dashboard stories 面同源）。
- **决策项独立成文件** `decisions.md`（一行一项、带「需谁/日期/状态」）：MORNING-BRIEFING 退化为叙事档案，不再当读面。
- **dashboard 复用**：stories 面已有产品面字段；另两面补「卡在哪/需拍板」panel，不重造。

## Stories

- `us-board-is-usable`（tide-dashboard.yaml v7）：看板真的能给人用——digest 是它的**命令面读法**（人 AI 同源），与看板视觉面同一判据来源。

## Out of Scope

- 不重做 dashboard 视觉。
- 不引入新存储（digest 是纯读面）。
- 不做历史趋势图（后续 `--since` 可加）。
