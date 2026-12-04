# Tasks

## 1. 龄分级（读面派生）

- [x] 1.1 `server/owner-inbox.js`（或前端派生）：为每个 waiting item 派生 `ageDays` 与 `staleness`（`new` <7d / `stale` 7–30d / `ancient` >30d）。不改存储，纯读面派生。
- [x] 1.2 `InboxPage` 分面/头展示「等你 X 件（含陈旧 Y）」；分面内新条目在前，陈旧收进折叠或次级排序。

## 2. 批量清理

- [x] 2.1 「陈旧」分组提供「批量驳回」/「归档选中」：复用各车道既有 reject 端点，`allSettled` 逐条回执（沿用 `packages/core` 的 `runBatch`/`runAction`），显示逐条成功/失败。
- [x] 2.2 归档/忽略要有可回查处（不静默删除）：要么写 archived 状态并在「已归档」视图可查，要么明确这是驳回（留 reject 审计）。

## 3. skill-candidate 不可评测诚实

- [x] 3.1 `server/skill-evolution.js` / inbox `skill-candidate` 车道：评测因缺 `scenario prompt`/evidence 无法进行时，item 标 `unevaluableReason`；UI 文案由「重跑评测」改为「不可评测（缺证据场景）——建议驳回或补充证据」。
- [~] 3.2 可选 TTL：N 天（如 30）未处理的 `unevaluated` 候选自动转 archived（带 reason），可查、不静默丢。 （可选 TTL 未做：自动归档涉及写面与审计，本轮用「批量驳回留 reject 审计」满足可回查。）

## 4. 验收

- [~] 4.1 真机 ego：`/inbox` 「等你」显示「含陈旧 Y」；陈旧 17 条 skill-candidate 可一键批量驳回/归档，回执逐条；处理后「等你」数下降且新条目在顶。 （未执行：本地禁 build、无已部署构建；需出片后真机验收。）
- [x] 4.2 负例：构造 5 条 40 天不可评测 + 2 条今天新 decision → 批量只动陈旧 5 条，新 2 条进位不被波及；归档后可回查。
- [x] 4.3 回归：计数口径仍与侧栏一致（与 fix-inbox-count 不冲突）；批量失败项逐条回执不吞。
- [x] 4.4 单测：龄分级边界（第 7/30 天）、unevaluable 标记、批量部分失败仍返回全部回执。