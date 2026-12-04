# Proposal

## Why

团队总览（智能体团队 → 综合看板）在舰队多时**静默少算**：它用 `/api/fleets/overview` 算「异常」与卡片状态，而该端点对 owner 的舰队清单硬 `.slice(0, 50)`，无任何 `truncated` 标记。

真机取证（2026-12-04，ego-browser，aloadtree 身份）：

- `/api/fleets` 返回 **82** 支（看板「总计 82 支」用它，正确）。
- `/api/fleets/overview` 返回 **50** 支（`server/routes/fleets.js:1889` `listFleets(...).slice(0, 50)`），**且响应体无 `truncated`/`omitted` 字段**。
- 前端 `TeamsOverviewBoard` 的异常判定 `isAbnormal(o, b)` 依赖 `o.counts`（来自 overview）——**第 51–82 支舰队永远拿不到 `o`**，其 `missing/vacant/failing` 一律判为非异常。即「总计 82」的分母配「异常基于 50」的分子，少算 32 支里的全部异常。
- 同端点 `openDecisions` 是对象 `{count, top[]}`，而 `/api/fleets` 与 `BoardFleet` 里 `openDecisions` 是 number——同一字段两种形状，任一处消费方按错形状读就会静默得 0/NaN（`TeamsOverviewBoard` 里 `x.f.openDecisions ?? 0` 直接参与排序）。
- 现场还观察到摘要条「异常统计不可用」——即 `overview.data===null` 时（该路由曾 500/抖动）所有异常判据整体失效，界面对「异常数」既不确认也不报错地退化为「不可用」，与「总计 82」并列时读者无从判断到底有没有异常。

这是一类「判据域比其名声窄」的缺陷（`judge-domain-must-not-narrow-beneath-its-name`）：`/overview` 自称团队总览却只覆盖 50 支，聚合面据此给出的「异常数」名不副实。

## What Changes

1. **不静默截断**：`/api/fleets/overview` 要么覆盖全部 owner 舰队，要么在响应里显式带 `truncated: true, total: N, returned: M`（与同仓 `fleet-iteration`/formation 已有的 `truncated` 诚实口径一致）。前端在 `truncated` 时**必须**把「异常/等你拍板」标注为「基于前 M / 共 N 支（未含其余）」或分页取全，绝不把 50 的聚合冒充 82 的结论。
2. **形状统一**：`openDecisions` 在 `/api/fleets`、`/api/fleets/overview`、`/owner/board` 三处统一为同一形状（二选一：全 number，或全 `{count, top}`），并在前端类型里固定；消除「按错形状读静默得 0」。
3. **异常统计不可用 ≠ 无异常**：`overview.data===null` 时摘要条的「异常」块必须继续显示「不可用/重试」，且不得与「总计 N」并列呈现出「看起来算过」的假象（现有 `abnormalUnknown` 文案保留；补一条：数据未覆盖全部舰队时同样不得显示确定的「N 个异常」）。

## Impact

- 能力：`agent-teams-overview`、`fleet` 读面聚合。
- 文件：`server/routes/fleets.js`（`/overview` 的 `slice(0,50)` 与响应形状；`/api/fleets`、`/owner/board` 的 `openDecisions` 形状）、`web/src/components/fleet/TeamsOverviewBoard.tsx`（截断/不可用态渲染、`openDecisions` 读取统一）、类型定义。
- 风险：中——影响看板口径与排序；须确保「异常数」不会因截断/失败被读成确定值。要回归：82 支 owner 的看板异常数覆盖全部；任一源失败时摘要条显示不可用而非 0；`openDecisions` 三处同形。
- 负例自证：构造 owner 有 >50 支、且第 60 支唯一的异常舰队 → 断言看板不会把它漏掉（或明确标注「未覆盖」），而不是显示「异常 0」。
