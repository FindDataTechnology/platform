# Proposal

## Why

⌘K 现在能「找到」对象（房间/文档/舰队/会话），但找到之后是半截：文档只跳到 `/knowledge` 列表、不定位到那篇；没有「最近访问」；对象只能「打开」，没有对象级快捷动作。真实工作台里，搜到一样东西的下一步往往是**对它直接做点什么**，而不是先跳到列表再找一遍。这一步不补，对象搜索就停在「索引」而非「入口」。

## What Changes

- **最近访问排序**：本机记住最近打开的房间/文档/舰队（少量、有时间上限），⌘K 打开时置顶，空查询即可「接着上次」。
- **文档定位**：文档对象项 SHALL 落到**具体那篇**（而非仅 `/knowledge`）；用 `?doc=<id>` 让知识面聚焦该文档。
- **对象级快捷动作**：对象项除回车「打开」外，提供次动作（⌘↵ 在新标签打开 / 复制链接），复用既有路由，不加后端。
- 缺数据/未登录的对象组仍整组缺席；一盏蓝灯不变。

## Capabilities

### New Capabilities
（无）

### Modified Capabilities
- `workbench-command-palette`: 新增「最近访问排序」「文档定位到具体文档」「对象级次动作」三项对象交互要求。

## Impact

- 代码：`web/src/components/CommandPalette.tsx`（recents 存储 + 文档深链 + 次动作）、`web/src/pages/DocumentsPage.tsx`（读 `?doc=` 聚焦）。
- 规格：`workbench-command-palette` 追加要求；不改导航/路由表（仅加 query 参数消费）。
- 不变：对象来源接口、缓存策略、权限过滤。
