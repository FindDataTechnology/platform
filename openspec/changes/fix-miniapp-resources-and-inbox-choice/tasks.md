# Tasks

## 1. 资源分页

- [ ] 1.1 `miniapp/src/pages/resources/index.tsx`：维护 `offset`；`onScrollToLower` 调 `listResources({type, limit:30, offset:items.length})` 追加并按 id 去重；筛选切换重置 offset。验证：45 个成果可滚动加载到全部，计数与列表一致。
- [ ] 1.2 与 web `useResourcesStore.loadMore` 同口径。

## 2. 待办多选

- [ ] 2.1 `miniapp/src/pages/inbox/index.tsx`：`item.options?.length>0` 时渲染 picker/segmented（默认 recommendation），`runAction` 取选中值写 `body.choice`。验证：多选项裁决可见并可改，提交值与选中一致。
- [ ] 2.2 与 web `<select>` 的 body 形状一致。

## 3. 验收

- [ ] 3.1 红绿对照：资源页只 30 条、待办不可选——先红后绿。
- [ ] 3.2 真机/沙箱：45 成果全部可达；多选裁决提交值与界面选择一致。附证据。
