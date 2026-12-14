# Design: 看板交互设计（卡片为核心）— b7 主导稿 2026-12-13 深夜

> 设计负责人：b7。依据：生产 API 实测（attention 分组 = failed:0 / blocked:16 /
> awaiting-verdict:133 / running:8）+ 用户三句定调（「以卡片为核心」「关联信息展示」
> 「任务管理」）。本稿是交互契约，实施岗按此实现，reviewer 按此审。

## D0 实测约束（决定了整个设计）

| 事实 | 数字 | 设计后果 |
|---|---|---|
| awaiting-verdict 卡 | **133** | 绝不能一卡一行平铺；它按定义无事可做（等外部快照），必须聚合成一行「等 CI 判词 · 133 张 · 最近一次判词 X 分钟前」 |
| blocked 卡 | 16 | 首屏主角：逐 change 分组、每卡可点开 |
| running 卡 | 8 | 第二层，带进度心跳（updatedAt 距今） |
| 每卡已有数据 | verdict.missing / verdict.open[].reason / role / kind / ageMs | 卡面与面板全部有据可渲染，不需要新后端字段 |

## D1 信息层级：三档「动作紧迫度」，不是三面

弃用「attention / stories / activity 三 tab 平权」的心智（当前实现）。用户打开看板
只问一个问题：**「我现在该动什么？」** 所以第一屏按紧迫度分三档：

```
┌─ 该你动 (act) ─────────────── 16 张 · 按 change 分组 ─────────────┐
│  ▸ tide-budget-aware-ordering            2 张                    │
│    ┌────────────────────────────────────────┐                   │
│    │ 卡 · --merge · tide-reviewer · blocked │                   │
│    │ 缺: ci(no run for a31d630) · acceptance│                   │
│    │ [返工] [追问]            age 25h       │                   │
│    └────────────────────────────────────────┘                   │
│  ▸ add-acp-turn-watchdog                 2 张                    │
└──────────────────────────────────────────────────────────────────┘
┌─ 在跑 (watch) ──────────────── 8 张 ──────────────────────────────┐
│  平铺小卡（无按钮）：change · 卡 · 角色 · 已跑 X 分钟              │
└──────────────────────────────────────────────────────────────────┘
┌─ 在等 (wait) ──────── 133 张 · 默认折叠成一行 ─────────────────────┐
│  ▸ 等 CI 判词 · 133 张 · 最新判词 4 分钟前（reader 活着）  [展开] │
└──────────────────────────────────────────────────────────────────┘
```

- **act**：status ∈ {blocked, failed} 且存在非 ci 的缺失项（=真欠账）。全展开。
- **watch**：running。小卡平铺（无动作按钮，点了能看面板）。
- **wait**：只缺 ci 的 blocked + awaiting-verdict。**折叠成一行**，行内含计数与
  「最新判词时间」（取 reader 最近一次 re-judged/red 事件）——一行就能回答「判据源
  还活着吗」。点开展开全量。
- stories / activity 降级为第二屏（tab），不再是首屏平权项。

## D2 卡片原型（一等对象）

卡面（≤3 行）：
```
[状态点] change 名 · 卡 id（去 bl- 前缀） · 角色        age
缺失项一行: ci(no run for a31d630) · acceptance(缺 verify-verdict)
[动作按钮按 posture 显示]
```
- 缺失项 MUST 取 gate 事件原文（`verdict.open[].reason` 截断到 80 字符），不做二次解释。
- 无 gate 记录显示「无判词记录」（灰），不许空。
- 同 change 卡片同一泳道；needs 链用卡间细线 + 序号（1.1 → 2.1 → 3.1）。needs 数据已在台账行。

面板（点卡展开，右侧抽屉）：
1. 头部：身份五元组 + 状态 + age
2. 事件时间线（task_events 倒序，最近 20 条，每条单行：时间 · kind · 摘要）
3. gate 四检明细（原文，按 status 着色）
4. 故事链接（change → blueprint story，未登记显示「未登记故事」）
5. 动作区（posture 决定；disabled 时显示服务端 reason 原文）

## D3 动作与留痕

- 动作集（首版只做两个，已存在 API）：**返工重派**（task.requeue/intervene rework）、
  **追问**（tide ask）。取消/优先级后续。
- 每次动作：乐观置灰 500ms → 真实响应回来才更新卡面；失败显示服务端错误原文（不吞）。
- posture=false（hosted 只读）：按钮 disabled + 显示 `intervention.reason`。

## D4 规模硬条件（写进验收，防糊弄）

- ≥300 卡时首屏 MUST 看到：act 全量分组概览 + watch 计数 + wait 一行。**默认平铺判失败。**
- wait 段展开后超过 50 张自动分页（一次渲染 50，滚动加载）。

## D5 不做（首版范围外）

- 拖拽改优先级、看板内直接写 tasks.yaml、历史趋势图。
- 多 pack 目录像（归 tide-board-multi-pack-hub，不在这卡）。

## 与现有实现的关系

`HumanBoardView.tsx`（751 行）已有 attention 列表 + 介入按钮 + 三 tab 壳。改造 = 重排首屏层级（D1）+ 卡片组件化（D2）+ 抽屉面板，后端字段全部已存在。
