# Tasks

## 1. 路由级骨架

- [x] 1.1 新增 `web/src/components/ui/route-skeleton.tsx`（页头 + 正文同形占位，全部文案由 props 传入，默认无文案）；验证：`npm run --workspace @platform/web typecheck` 通过。
- [x] 1.2 把 `App.tsx` 的 `RouteFallback` 换为 `RouteSkeleton`；验证：逐字确认 `App.tsx` 中不再出现 `Loading…` 字面量（`grep -n "Loading…" web/src/App.tsx` 无输出）。
- [x] 1.3 补一条 e2e：冷载 `/zhiyu` 时门控 ZhiyuPage chunk，断言 `route-skeleton` 可见、无 `Loading…` 文本，放行后骨架消失；验证：`e2e/loading-states.spec.js` 在公开仓 CI 的 e2e 分片中通过（06be5b3 聚合未把它列入 red）。（真机节流下未捕捉到骨架窗口，需在 e2e 里用 route 拦截或 preload 断言构造）

## 2. 智语首页加载门

- [x] 2.1 `ZhiyuPage` 用既有 `enabled === null` 表达首读未答（不新增第二个状态），成功/失败分别落到内容/错误；`read-all` 仍排在读成功之后；验证：读代码确认请求序列未变，`typecheck` 通过。
- [x] 2.2 渲染顺序改为「错误 → 骨架 → 列表/空态」，骨架用 `SkeletonList`（`data-testid=zhiyu-loading`）；验证：读代码确认空态分支只在 `enabled === true` 且数组为空时可达。
- [x] 2.3 冷载（门控 `/api/zhiyu/rooms` 等三读）与热载各跑一次 e2e；验证：`e2e/loading-states.spec.js` 断言在飞时为骨架、无 rooms 卡与空态按钮，放行后才出现空态与 AI 入口；线上用 CDP 暂停 4 个 `/api/zhiyu/*` 请求复现同一读数（骨架=true, rooms=flase → 放行后 rooms=true）。

## 3. 舰队右栏与两处裸文案

- [x] 3.1 `FleetsPage` 的详情/画布/运行记录三处 `…loading` 文本替换为同形 `Skeleton`（画布=大矩形、运行记录=`SkeletonList`）；验证：`grep -n "fleets.canvas.loading\\|fleets.runs.loading" web/src/pages/FleetsPage.tsx` 不再命中渲染分支，三处均为骨架元素。
- [x] 3.2 `ExtensionsPage`、`CustomPresetsPage` 的整页加载文本替换为 `SkeletonList`；验证：`grep -n "common.loading" web/src/pages/ExtensionsPage.tsx web/src/pages/CustomPresetsPage.tsx` 不再命中首屏加载分支。

## 4. 缓存优先路径验收

- [x] 4.1 检查应用中心与智能体市场各 tab 的 `useListCache` 消费方：确认 `refreshing` 期间不把 `data` 置空、后台失败不覆盖内容；验证：读 `hooks/useListCache.ts` 确认冷载 `error` 仅在重试预算耗尽后置位、后台失败保留 `loaded` 与原数据。
- [ ] 4.2 补一条 e2e：带缓存重进 `/apps`，首帧即有卡片且不出现 `app-card-skeleton`；验证：该断言在缓存命中路径绿，在清缓存路径红（负例自证）。

## 5. 验收

- [x] 5.1 本地跑 `npm run typecheck`（web）并附输出；e2e 与全量交 CI/真机（本机 8GB 不跑构建与 Playwright）。
- [~] 5.2 真机（egobrowser）逐页走一遍：`/zhiyu`、`/fleets`、`/extensions`、`/custom-presets`、`/apps`、`/agents`，冷载与热载各一次；验证：冷载无假空态、热载无骨架闪烁，记录读数。（已验：线上 `/zhiyu` 用 CDP 暂停 API 复现骨架→内容；demo `/fleets` 空态与 `/machines` 懒载；未逐页走 extensions/custom-presets/apps/agents 的热载）

## Workflow follow-up

- 依项目评审要求归档该变更。
- 归档后核对 `origin/main` 是否含该 archive 目录。
