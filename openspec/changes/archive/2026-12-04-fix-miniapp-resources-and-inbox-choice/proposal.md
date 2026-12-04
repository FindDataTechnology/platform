# Proposal

## Why

小程序两处读面/交互缺陷：

1. **资源页只拉第一页 30 条，却显示「共 N 个」。** `lib/resources.ts:55` 只 `listResources({limit:30})`（`LoadResult` 带 offset 但调用方从不使用）；`pages/resources/index.tsx:353` 页头展示服务端 `total`（全量），列表 ScrollView 无 `onScrollToLower`，没有触底加载。web 同名页有 `loadMore`。账号有 45 个成果时页头「共 45 个」、滚动到底只有 30 张，后 15（含最近生成的图表）无入口。
2. **待办多选裁决不渲染选项，直接按推荐值提交。** `InboxItem` 带 `options[]`+`recommendation`；web 在 waiting 段为有选项条目渲染 `<select>`（默认推荐、可改）。小程序 `pages/inbox/index.tsx:104` `body.choice = item.recommendation ?? item.options?.[0]?.value ?? ""`，页面只渲染按钮、无 options UI。用户看不到、也改不了自己「同意」的是哪个选项（如 [批准/驳回/转交]，recommendation=转交，点主按钮即提交「转交」）。

## What Changes

- 资源页：维护 `offset`，`onScrollToLower` 调 `listResources({type, limit:30, offset:items.length})` 追加并按 id 去重；筛切换重置 offset。（core 已支持 offset。）
- 待办：`options.length>0` 时渲染 picker/segmented 选 options，`runAction` 取选中值（默认 recommendation）写 `body.choice`，与 web 同 body 形状。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。修复 miniapp 资源分页/待办选择，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `miniapp/src/pages/resources/index.tsx`、`miniapp/src/pages/inbox/index.tsx`。
- 影响人群：小程序用户（成果不可达、裁决选错选项）。

**Non-goals**：不改服务端分页/裁决生产方；不改 web。
