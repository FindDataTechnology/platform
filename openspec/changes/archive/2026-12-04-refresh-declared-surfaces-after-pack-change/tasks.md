# Tasks

## 1. 基线与取证

- [x] 1.1 在基于 `gitee/main` 的 worktree 动手。验证：`git rev-parse --short HEAD` 等于当前 `gitee/main`。
- [x] 1.2 复现：装/卸一个声明 `surfaces` 的 pack（或直接改 `installed_packs`），观察不刷新页面时 `resolvedLayout.declared` 不变。验证：把复现命令与观察结果写进本变更 `evidence.md`。

## 2. 客户端刷新

- [x] 2.1 方案①（默认）：`web/src/App.tsx` 既有的 `catalog_changed`（catalogVersion 变化）处理里，除 `listCacheInvalidate("catalog")` 外调 `void refreshAppConfig()`。验证：单测断言 `catalog_changed` 后 `loadAppConfig` 被调、store 更新。
- [x] 2.2 方案②（备选/叠加，未采用：方案①已覆盖全部三条写路径与其它标签页）：`web/src/lib/packs-api.ts` 的 `installPack`、`uninstallPack`、导入函数在成功后调 `void refreshAppConfig()`。验证：安装 api mock 成功后断言 store 更新。
- [x] 2.3 若某些卸载/导入路径没有广播 `catalog_changed`，补广播（服务端一处），不要求前端轮询。验证：grep 三条写路径都有 `broadcast({type:"catalog_changed"})`。

## 3. 测试

- [x] 3.1 单测：`loadAppConfig` 在安装态变化后被调用，`resolvedLayout.declared` 反映新值。
- [x] 3.2 e2e（已写入 e2e/packs.spec.js，交 CI 跑；本机不跑 playwright）：声明集变化后不 reload，侧栏入口与路由门即时反映（出现/消失）。钉「无手动刷新」这一条，不用 `page.reload()`。
- [x] 3.3 本机只跑受影响单文件（scripts/test-app-config-refresh.mjs 5/5 绿）；全量交 GitHub CI。

## 4. 验收

- [~] 4.1 真机：装/卸 `packs/knowledge` 各一次，不手动刷新，入口即时出现/消失、路由可进/不可进。把命令与截图/输出写进 `evidence.md`。
      —— 需真机/浏览器；hermetic e2e（`e2e/packs.spec.js`「no reload」）+ `test-app-config-refresh.mjs` 5/5 绿（@ `d25a1ea26`），交 CI/真机。
- [~] 4.2 该变更与 `graduate-memory-and-zhiyu-surfaces` 的验收联动：memory/zhiyu 装/卸同样即时生效。若 4.1 通过，本项以同一机制成立，记录即可。
      —— 同一 `refreshAppConfig()` 机制，随 4.1 真机验收。
- [~] 4.3 等一次含本变更的公开 CI run 报绿后再归档。
      —— 代码+单测绿 @ `d25a1ea26`；CI 全绿由后续公开 run 判。
