# Design

## Context

`MemoryPage.tsx` 首屏自上而下：说话人归属卡 → 筛选 chips → 漏斗卡 → 本周节奏卡 → 晋升箱 → 视图 Tabs → 条目列表。漏斗与节奏各是独立条件块（`!degraded && !loading` 才渲染）。规格 `memory-portal-ui` 现要求「以蒸馏漏斗为主视图 / 首屏先见晋升箱」。

## Goals / Non-Goals

**Goals:** 列表首屏可见；漏斗+节奏收进一个默认收起的概览；不碰数据/筛选/降级。

**Non-Goals:** 不改读取接口、筛选语义、晋升手势、降级口径；不动说话人归属卡与视图 Tabs。

## Decisions

- **D1 用原生 `<details>` 包裹漏斗+周节奏**，而不是引入折叠 state。理由：零 state、可键盘可达、改动面最小——只需在漏斗块前插 `<details><summary>`、在周节奏块后闭合，内部既有条件/terdnary 不动。
- **D2 摘要行显示 L0/L1/L2 计数**（数字，locale 无关）以便收起时也能一眼看到分布；数据未就绪/降级时只显示标题。
- **D3 晋升箱与列表仍首屏可见**；晋升箱保持在列表上方（用户要的只是把统计收起来，不是藏动作项）。

## Risks / Trade-offs

- 收起后漏斗默认不可见 → 依赖「首屏看到漏斗」的老用法需展开一次；已同步改规格场景。
- `memory-funnel`/`memory-weekly` testid 在收起时不在视口（仍在 DOM，`<details>` 关闭时内容 display:none）——已核无 e2e 断言其默认可见。
