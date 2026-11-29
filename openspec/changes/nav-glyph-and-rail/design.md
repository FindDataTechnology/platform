# Design

## Context

导航字形今天只存在于客户端的一张三行之一的表：`web/src/components/Sidebar.tsx` 的 `NAV_ICONS`（slug → lucide 组件）。注册表（`packages/core/src/lib/surfaces.ts`）有意不带字形——服务端从不需要一个图形，这条边界是对的，本变更不打破它。

但客户端持有的是**组件**，没法在无 React 的测试里检查；于是「同一集合内不撞形」这类不变量没有落点。仓库里已有的 `scripts/test-nav-inbox.mjs` 证明了另一条路可行：`node:test` + 一个把 `.ts` 当模块解析的 hook，可以直接 `import` `packages/core` 的纯数据模块。

见 proposal.md「Why」了解问题本身。

## Goals / Non-Goals

**Goals:**

- 让「字形」成为可检查的契约：谁拥有、缺了怎么判、撞了怎么判。
- 字形选择有可复述的理由，评审能拒绝「AI 感」选型。
- 收起轨道不丢家族分组。

**Non-Goals:**

- 不把 lucide 或任何渲染依赖引入 `packages/core`。
- 不改导航集合、顺序、家族归属、路由、testid、i18n key。
- 不解决 `机群`/`智能体团队`/`机器` 的标签近义问题（只在风险节里记账）。
- 不做主题化字形（自定义图标包）——没有这个需求。

## Decisions

### D1：字形**标识**进 core，字形**组件**留 web

新增 `packages/core/src/lib/nav-glyphs.ts`，导出一张 `NAV_GLYPH_IDS: Record<string, string>`（slug → lucide 图标名，如 `"fleets": "users-round"`），与 `surfaces.ts` 相邻。`Sidebar.tsx` 改为按这个 id 查一张本地 `id → 组件` 表渲染。

理由：

- 唯一性检查可以在 `node --test` 里跑，不需要 React、不需要浏览器、不需要从 `.tsx` 里正则抠字符串。
- core 仍不依赖任何渲染库——表里是字符串，不是组件。
- 与既有 `NAV_SURFACES` 同目录，加 slug 时「就在旁边」，减少只加一半的机会。

备选：把组件直接放 core（否——引入 lucide 依赖，违反 core 的服务端可用性）；在测试里解析 `Sidebar.tsx` 源码（否——脆，重命名即误判）。

### D2：唯一性按**解析后的可见集合**判定，覆盖每个出厂/预置预设

检查读取 `FACTORY_PRESETS` 的每一个预设，用 `resolveLayout` + `predicateAllows` 求出该预设的可见 nav 集合（桌面与浏览器两种 facts 各跑一次），断言：

1. 集合内不存在两个 slug 映射到同一 glyph id；
2. 每个可见 slug 都有映射（缺失判红并指名）；
3. 映射的 glyph id 不等于外壳常驻控件的 id（`sliders-horizontal` 工作台、`settings` 设置）。

桌面 facts 会把 `fleet` 放进来，因此 `fleet` 的字形也被覆盖。

备选：只查注册表全集（否——会要求被永久隐藏的 `blueprints` 也占一个不冲突的字形，制造无意义的约束）。

### D3：折叠轨的家族分隔线是 `role="separator"` 的纯展示元素

在折叠轨渲染循环中，于「家族首成员」之前插入一条 `<div role="separator" aria-label={家族名}>`，视觉上是一条 1px 的分隔线。不拦截点击、不响应悬停展开、不参与焦点顺序。

为什么不复用展开态的家庭头：展开态的头是**按钮**（可折叠）；折叠态不提供折叠（轨道本来就窄），所以只保留分组边界，不复制控件。为什么不给每个图标加家族色：颜色不能单独表意（`web-design-system` 已有纪律），且 4 种色相在 16px 图标上不可靠。

### D4：字形表覆盖 `blueprints`，但不要求它可见

`blueprints` 的导航入口已退役，但 slug 仍是有效深链目标。表里保留它的字形，避免「加回导航时忘了配」；唯一性检查不把它算进任何可见集合。

### D5：运行期缺字形仍退化为圆点

`Sidebar.tsx` 现有行为是缺映射时渲染一个 1.5px 圆点而不是崩溃。保留这个降级（生产上少一个图标好过白屏），把「缺失」的判红放在测试里。两者不矛盾：测试管作者，降级管线上。

## 字形映射表（本变更的确定值）

| slug | 中文 | 现字形 | 新字形 | 理由 |
|---|---|---|---|---|
| `inbox` | 待办 | `inbox` | 不变 | 收件箱语义准确 |
| `chat` | 对话 | `message-square` | 不变 | 单线对话 |
| `knowledge` | 资料库 | `book-open` | 不变 | 被翻阅的书 |
| `resources` | 成果 | `folder-open` | `folder-output` | 与资料库区分：成果是「取出来用的产物」 |
| `memory` | 记忆 | `brain` | 不变 | 准确 |
| `agents` | 素材市场 | `sparkles` | `store` | 市场=货架，不是「AI 魔法」 |
| `tuning` | 调优 | `sliders-horizontal` | `list-checks` | 与工作台按钮同形；调优的实质是逐条过审 |
| `fleets` | 智能体团队 | `network` | `users-round` | 团队=人群；与机器的设备形区分 |
| `machines` | 机器 | `server` | `monitor-cog` | 设备=一台被管理的终端 |
| `flows` | 流转 | `square-kanban` | 不变 | 看板 |
| `fleet` | 机群（本机运行时） | `ship` | `laptop` | 本机运行时=本机 |
| `tasks` | 自动化 | `clock` | `workflow` | 时钟只表达「定时」，不表达编排 |
| `apps` | 应用 | `layout-grid` | 不变 | 九宫格 |
| `channels` | 渠道 | `message-square` 系 | `radio` | 对外广播/渠道 |
| `zhiyu` | 智语 | `message-square` 系 | `headset` | 多人会话（非客服）；与渠道的广播形区分 |
| `blueprints` | 蓝图构造间 | `drafting-compass` | 不变 | 仅深链，不可见 |

`zhiyu` 在 `headset` 与 `swords` 之间二选一：取 `headset`——`swords` 的「交锋」语义在产品里没有依据。

## Risks / Trade-offs

- **一张截图基线会变** → 仓库里目前没有按字形比对的视觉基线（只有 e2e 的 testid 断言），风险低；若有外部截图用例，更新快照即可。
- **`users-round` 与 `user` 系头像图标在别处出现，可能被误读为「个人资料」** → 只出现在导航上下文，tooltip 有中文标签；若线上反馈混淆，改 `users`.
- **`机群` 标签与 `laptop` 字形仍不对应** → 记账：标签重命名是独立事项，本变更不夹带；设计里显式标注。
- **core 新增一张表，可能被误当作「注册表」扩展** → 文件头注释写明：这是字形**标识**，不是面注册；加面仍然只改 `surfaces.ts`。

## Migration Plan

1. 新增 `nav-glyphs.ts` 与唯一性测试；先让它对旧映射判红（证明检查有效）。
2. 改 `Sidebar.tsx` 取用新表；红转绿。
3. 折叠轨加分隔线 + 一条 e2e/单元断言。
4. 回滚：单个前端提交可整体 revert；无数据、无配置、无服务端状态。

## Open Questions

无。
