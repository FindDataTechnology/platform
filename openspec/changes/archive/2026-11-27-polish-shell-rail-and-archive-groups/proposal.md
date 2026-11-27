# Proposal

## Why

壹座外壳的三处「内容一多就失序」：折叠侧栏是整块消失，收起后连自己在哪条线都看不见，
恢复钮还压在页面标题上；智语首页把进行中与已结束的空间平铺在一起；智能体团队页把已归档
团队混进列表与批量表，管理表的状态列还直接显示英文原值、没有走统一的彩色胶囊。

## What Changes

- 桌面侧栏折叠从「整块隐藏」改为 **56px 图标轨**：悬停 / 键盘聚焦时以浮层展开为 240px，
  不影响内容列宽度；轨内提供「钉住」把浮层变常驻。Ctrl/Cmd+B 语义不变，持久化键不变。
  **BREAKING**（对外行为）：折叠后不再渲染内容区的浮动恢复钮，探针 `nav-expand` 随之移除；
  `add-sidebar-collapse` 归档的旧契约由下面的 MODIFIED spec 取代。
- 智语首页：空间列表按 **进行中 / 已结束（N）** 分组，已结束组默认折叠。
- 智能体团队：左栏列表与管理表把 **已归档（N）** 收进默认折叠的分组；综合看板的汇总口径不变
  （仍按 spec 统计全部团队）。管理表的状态列改用统一的彩色胶囊 + 本地化标签。
- 清掉折叠态恢复钮盖住页面标题的旧问题（图标轨自带展开入口，浮动钮删除）。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `app-navigation`: 折叠态的呈现从「全隐藏 + 内容区浮动恢复钮」改为「图标轨 + 悬停浮层 + 钉住」。
- `zhiyu-room`: 首页空间列表新增「已结束」折叠分组。
- `agent-teams-management`: 团队清单新增「已归档」折叠分组，状态列统一本地化彩色胶囊。

## Impact

- `web/src/App.tsx`、`web/src/components/Sidebar.tsx`（折叠外壳）
- `web/src/pages/ZhiyuPage.tsx`、5 份 locale 的 `zhiyu.rooms.*`
- `web/src/pages/FleetsPage.tsx`、`web/src/components/fleet/TeamsManagementView.tsx`、
  新增 `web/src/components/fleet/stateStyles.ts`、locale 的 `fleets.manage.*`
- 无服务端、无 API、无依赖变化。
