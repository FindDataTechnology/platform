# Tasks

## 1. 资源分页

- [x] 1.1 `miniapp/src/pages/resources/index.tsx`：`onScrollToLower` 调 `loadResources({type, offset:items.length})`，`mergePage` 按 id 去重追加；筛选切换重置并递增代次号丢弃过期响应；分页失败不清零 total（仍可继续触底）。验证：`pagination.test.mjs` 9 用例全绿。
- [x] 1.2 与 web `useResourcesStore.loadMore` 同口径（offset 追加 + 去重）。

## 2. 待办多选

- [x] 2.1 `miniapp/src/pages/inbox/index.tsx`：`options.length>0` 渲染 `Picker`（默认 recommendation），`runAction` 取选中值写 `body.choice`（`resolveChoice`）。验证：`inbox-choice.test.mjs` 4 用例全绿。
- [x] 2.2 与 web `<select>` 的 body 形状一致（同为 `body.choice`）。

## 3. 验收

- [x] 3.1 红绿对照：`pagination.test.mjs`（9 用例，含「分页失败 total 不清零/仍可触底」「过期响应不混入」两处红→绿）、`inbox-choice.test.mjs`（4 用例）。
- [~] 3.2 真机/沙箱：本机无微信开发者工具/小程序运行时（且 8GB 禁本地全量 build），无法真机点验。45 成果滚动全达、多选裁决提交值与界面一致需在真机/沙箱补验。
