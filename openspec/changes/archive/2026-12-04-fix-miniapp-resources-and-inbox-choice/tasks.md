# Tasks

## 1. 资源分页

- [x] 1.1 `miniapp/src/pages/resources/index.tsx`：`onScrollToLower` 调 `loadResources({type, offset:items.length})`，`appendUnique` 按 id 去重追加；筛选切换重置。验证：`pagination.test.mjs` 4 用例全绿。
- [x] 1.2 与 web `useResourcesStore.loadMore` 同口径（offset 追加 + 去重）。

## 2. 待办多选

- [x] 2.1 `miniapp/src/pages/inbox/index.tsx`：`options.length>0` 渲染 `Picker`（默认 recommendation），`runAction` 取选中值写 `body.choice`（`resolveChoice`）。验证：`inbox-choice.test.mjs` 4 用例全绿。
- [x] 2.2 与 web `<select>` 的 body 形状一致（同为 `body.choice`）。

## 3. 验收

- [x] 3.1 红绿对照：新增 `pagination.test.mjs`、`inbox-choice.test.mjs`（8 用例全绿）。
- [~] 3.2 真机/沙箱：本机无微信开发者工具/小程序运行时（且 8GB 禁本地全量 build），无法真机点验。45 成果滚动全达、多选裁决提交值与界面一致需在真机/沙箱补验。
