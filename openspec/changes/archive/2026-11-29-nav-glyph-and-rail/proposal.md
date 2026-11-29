# Proposal

## Why

侧边导航是产品里被点击最多的一块，但它的图标映射是逐条手工加上去的，从未被当作契约检查过。今天的结果有三类问题：

1. **两个可见条目共用同一字形**：`channels`（渠道）与 `zhiyu`（智语）都是 `MessagesSquare`。展开态有文字还能分辨；一旦收成 56px 图标轨，图标是唯一标识，这两个目的地不可区分。
2. **同一列里出现重复形状**：`tuning`（调优）的 `SlidersHorizontal` 与图标轨底部「工作台」按钮完全同形，靠位置猜。
3. **语义错位**：`agents`（素材市场）用 `Sparkles`（"AI 魔法"）、`tasks`（自动化）用 `Clock`（更像定时器）、`fleet`（本机运行时）用 `Ship`、`resources`（成果）与 `knowledge`（资料库）分别是 `FolderOpen`/`BookOpen`（16px 下都是"一个开口容器"）。

另一个缺口是折叠态丢掉信息架构：展开时四个家族（知识/构建/运行/接入）把它们分开，折叠后 14 个图标平铺，家族边界消失。

图标属于导航的**识别层**，而识别层目前没有任何唯一性或语义约束，所以每加一个面就多一次撞车的机会。本变更把图标映射升级为一条可检查的契约，并让折叠轨道保留家族分组。

## What Changes

- **建立语义图标表**：每个导航 slug 一个专属字形，按面的**动作**而非"AI 感"选型（市场=货架、团队=人群、机器=设备、渠道=广播、智语=多人会话、自动化=流程、成果=产出）。
- **唯一性不变量**：可见导航集合内任意两个条目的图标 MUST NOT 相同；导航图标 MUST NOT 与轨道底部的工作台/设置字形重复。这条由单测守住，而不是靠人眼。
- **新增/替换映射**（实现时以设计文档的表为准）：
  - `agents` Sparkles → `Store`
  - `tuning` SlidersHorizontal → `ListChecks`
  - `fleets` Network → `UsersRound`
  - `machines` Server → `MonitorCog`
  - `fleet` Ship → `Laptop`
  - `channels` MessagesSquare → `Radio`
  - `zhiyu` MessagesSquare → `Headset`
  - `tasks` Clock → `Workflow`
  - `resources` FolderOpen → `FolderOutput`
  - 其余保持（`inbox` Inbox、`chat` MessageSquare、`knowledge` BookOpen、`memory` Brain、`apps` LayoutGrid、`flows` SquareKanban）。
- **折叠轨道保留家族分段**：四个家族在图标轨上以细分隔线隔开，分隔线的 `title`/`aria-label` 为该家族名；单成员家族不画分隔线（与展开态压平规则一致）。
- **身份不变**：slug、route、testid、i18n key 全部不动；本次只改字形与轨道分组，不改任何路由或预设解析。

**非目标**

- 不改导航条目集合、顺序、家族归属（仍归 `app-navigation` / `sidebar-nav-families` 治理）。
- 不改折叠/展开的交互语义（悬停不展开、Ctrl/Cmd+B、持久化）——只加分隔线。
- 不改 `机群`/`智能体团队`/`机器` 这三个中文标签的命名（命名调整另案，本变更只在设计文档里记下这处近义冲突）。

## Capabilities

### New Capabilities

- `nav-iconography`: 导航图标作为契约——每个 slug 的语义字形、可见集合内的唯一性不变量、以及与外壳其他控件（工作台/设置）不撞形的约束。

### Modified Capabilities

- `sidebar-nav-families`: 新增一条要求——折叠图标轨仍须以分隔线保留家族分组；既有折叠语义（进入时展开、显式折叠可被尊重、状态持久化）不变。

## Impact

- **代码**：`web/src/components/Sidebar.tsx` 的 `NAV_ICONS` 表与折叠轨渲染；新增一条单测（映射完整性 + 唯一性 + 与外壳字形不撞）。无服务端改动、无路由改动、无 API 改动。
- **规格**：新增 `nav-iconography`；`sidebar-nav-families` 增加一条 delta。
- **部署**：纯前端，随 web 产物出片；不涉及配置或数据迁移。
- **兼容**：图标是展示层，slug/testid 不变，任何 e2e/预设/深链均不受影响；只有以字形截图做基线的地方需要更新快照（若存在）。
