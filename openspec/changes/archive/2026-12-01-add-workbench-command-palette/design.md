# Design

## Context

导航真源是 `packages/core/src/lib/surfaces.ts`：`NAV_SURFACES`（15 项）+ `NAV_FAMILIES`（4 族）+ `SETTINGS_SURFACES`，且注释明确"客户端不自行推导哪些面属于一起"——族成员就在这里。`App.tsx` 有 43 条路由，`localizedLayout` 由服务端按权限收窄后下发（`resolvedLayout.nav/settings`）。副驾（CopilotDock）已有全局事件 `copilot-dock:open` 与 `BOARD_VIEW_*`。目前无任何 ⌘K/命令面板实现。

## Goals / Non-Goals

**Goals:** 一个键盘唤起的意图入口，覆盖"去面 / 设置分区 / 动作 / 对象"；列表从既有注册表派生；可访问；一盏蓝灯。

**Non-Goals:** 不改导航族、不改路由、不加后端枚举；不做全量对象搜索索引（对象项只覆盖本地已有 store/轻量接口的最近项，数据缺则不出）；不替代各面的本地搜索。

## Decisions

- **D1 列表派生自注册表，不硬编码。** 面板运行时从 `NAV_SURFACES`/`NAV_FAMILIES`/`SETTINGS_SURFACES` 生成"跳转项"，并按权限过滤（只呈现 `resolvedLayout` 已包含的 slug）——与侧栏读同一份真相，不另造清单。
- **D2 动作表是显式的、小。** 动作（新建对话/文档/团队/空间、打开副驾、设置）是常量表，每项声明 `label / keywords / run()`；`run()` 复用既有触发（navigate 到面并带"新建"意图、或 dispatch 既有事件），不新增服务端接口。
- **D3 对象项为多来源、懒加载、渐进并入。** 来源：会话（chat store 已在内存）、房间（`/api/zhiyu/rooms`）、文档（`/api/documents`）、舰队（`/api/fleets`）——四者都是既有轻列表接口，不新增搜索重接口。打开面板时**先渲染动作/去处/导航**，对象组用各来源的懒请求在返回后并入（`Promise.allSettled`），单个来源失败只丢该组；并入时不动输入焦点/不重置已输入文本。每组 Top N（如 6）+ 模块级短缓存（约 30s），同一会话多次开关不重复请求。缺数据/未登录/无权限的组整体缺席，不空转、不伪造占位。
- **D4 键盘与可访问。** 单输入框 combobox，`role=listbox` 结果、`aria-activedescendant` 跟随；↑/↓ 移动、Enter 执行、Esc 关闭；⌘K/Ctrl-K 全局切换，输入框获得焦点。
- **D5 impeccable 方向（延续 Night Workbench）。** 浮层=居中、最大行宽、发丝线、色调分层；选中行用既有 Workbench Blue 的 tint（不新增色相）；分组标题用 micro-label；空结果像话地说"没匹配"。craft floor：图标用 lucide、无自造字符、焦点/滚动条统一。

## Risks / Trade-offs

- **与各面"新建"重复**：动作项是入口不是替代；面内按钮保留，两者都 navigate 到同一新建流程。
- **对象项数据一致性**：仅在本地 store 有数据时出现，宁可少不假；不为此拉重接口。
- **⌘K 冲突**：浏览器/输入框内默认行为需 let-through（聚焦输入框时 ⌘K 不抢；Esc 先关面板）。以 e2e 覆盖"输入框内不触发"。
- **权限**：面板只列 `resolvedLayout` 里有的面，和侧栏一致；不在客户端猜测隐藏面。
