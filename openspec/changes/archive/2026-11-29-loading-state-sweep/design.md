# Design

## Context

- `web/src/components/ui/states-kit.tsx` 已提供 `Skeleton` / `SkeletonList` / `EmptyState` / `ErrorState`，零硬编码文案。
- 懒载路由统一挂在 `App.tsx` 的一个 `<Suspense fallback={<RouteFallback/>}>` 下，`RouteFallback` 是一行文本。
- `web/src/hooks/useListCache.ts` 已在应用中心使用：内存/会话级缓存 + `coldRetry`，状态有 `loading | ready | error` 与 `data`。
- 智语首页一次并发三读（rooms / invites / notifications），随后对 `notifications/read-all` 发一次写；这个顺序是既有 e2e 修过的（先读后清），不能被打乱。
- `/fleets` 的左栏是 `useListCache` 消费的骨架；右侧详情面板是独立取数，目前用文本占位。

## Goals / Non-Goals

**Goals:**

- 三个加载瞬间（路由模块未到、首帧取数未回、后台刷新）各有明确呈现，且三者互不冒充。
- 用一套复用组件解决整站问题，而不是逐页写各异的占位。

**Non-Goals:**

- 不给智语首页引入缓存（见 proposal 的非目标说明）。
- 不重写 `useListCache` 的语义；只补它缺少的「刷新中不清屏」的显式约束与消费方式。
- 不改流式聊天、上传队列等已有自身进度语义的地方。

## Decisions

### D1：`RouteFallback` 换成复用组件 `RouteSkeleton`（页头 + 正文同形）

新增 `web/src/components/ui/route-skeleton.tsx`：渲染与 `PageShell` 同留白的页头占位（标题条 + 副标题条 + 右侧主行动块）和正文 2–3 行卡片占位。`App.tsx` 的 `Suspense` fallback 改用它，所有懒载路由一处生效。

替代方案「每个页面自己 `Suspense`」：需要给 30 多个 route 各加一层，且必然有人漏写；一个 fallback 组件是最小改动且无法漏。

### D2：三态互斥用显式状态，而不是 `data.length === 0`

智语首页新增 `loading` 布尔（初值 true，`refresh` 成功后置 false，失败进入错误态）。渲染顺序固定为：`enabled === false` → 错误页；`loading === true` → 房间骨架；否则列表/空态。空态只在 `refresh` 成功且数组为空时出现。

`read-all` 的 POST 仍保持在读成功之后触发（既有顺序是 feature，见 `ZhiyuPage.tsx` 头注释），加载门只控制渲染，不改变请求序列。

### D3：舰队右栏的文本占位换成区块骨架，不改取数

详情/画布/运行记录三处把 `…loading` 文案替换为与区块同形的 `Skeleton` 块（画布=大矩形，运行记录=`SkeletonList`）。数据来源、轮询、错误态不动。这是纯呈现替换，不引入新状态。

### D4：裸 `common.loading` 文案清零，限定在导航面内

`ExtensionsPage`、`CustomPresetsPage` 的整页加载文本替换为 `SkeletonList`。范围限定在 `web/src/pages/**` 的导航面；设置弹层、对话框内的瞬时加载文案不在本次范围内（它们是局部动作反馈，不是页面首屏）。

### D5：缓存优先规则不新增机制，只约束既有 `useListCache` 消费方式

`useListCache` 已经满足「有数据先画」；本变更在规格里把「刷新中不得清屏」写成契约，并在应用中心与市场各 tab 的验收里验证。若发现某消费方在 `refreshing` 时把 `data` 置空，就地改为保留旧数据。

替代方案「引入 react-query / SWR」：为一个已经工作的 30 行 hook 引入依赖与一整套状态模型，不值得。

## Risks / Trade-offs

- **路由骨架在极快加载下可能闪一下** → 骨架用极轻的 `animate-pulse`，且 Suspense 的 resolve 是同步绘制；若在慢网下仍嫌闪，可后续加最小显示时长（不在本次范围，避免为了观感加延迟）。
- **智语首页加载门可能与既有 e2e 的时序断言冲突**（该页有「5.5 秒余量」记录）→ 加载门只增加一次渲染分支，不增加请求；e2e 的等待条件从「房间列表可见」改为同义即可，不改变超时。
- **统一验收需要冷/热两条路径** → 任务里显式要求清缓存与不清缓存各跑一遍，否则只验到一半。
- **缓存优先在测试环境可能掩盖「后台刷新失败」** → 保留既有静默降级，并在设计里明确错误不覆盖内容。

## Migration Plan

逐个面替换，每一步可单独出片；全部为前端提交，无数据迁移。回滚 = revert 对应提交。顺序：路由骨架（全站收益最大）→ 智语加载门 → 舰队右栏 → 两处裸文案 → 缓存路径验收。

## Open Questions

无。
