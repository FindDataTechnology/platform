# Tasks

## 1. overview 不静默截断

- [ ] 1.1 `server/routes/fleets.js:1889` 的 `.slice(0, 50)`：改为覆盖全部 owner 舰队（若性能不允许，则保留上限但响应体加 `truncated: true, total, returned`）。
- [ ] 1.2 响应体（空/满皆）带 `total`（owner 舰队总数）与 `returned`（本次返回数），`truncated = total > returned`。
- [ ] 1.3 自证：owner 82 支时 `/api/fleets/overview` 的 `total=82`；若仍截断则 `truncated=true`。

## 2. 前端按截断诚实渲染

- [ ] 2.1 `TeamsOverviewBoard` 读 `overview.truncated/total`；`truncated` 时摘要条「异常/等你拍板」标注「基于前 {{returned}} / 共 {{total}} 支」或自动取全（若 1.1 改覆盖全量则此分支移除）。
- [ ] 2.2 `overview.data===null`（源失败）保持「异常统计不可用」+ 重试，且**不得**与「总计 N」并列显示确定的异常数。
- [ ] 2.3 单测：覆盖全量时异常数=全部；truncated 时标注未覆盖；源失败时显示不可用。

## 3. openDecisions 形状统一

- [ ] 3.1 决定统一形状（建议全 `number`，因 `BoardFleet`/`/api/fleets` 已是 number，改 `/overview` 侧更小）。`server/routes/fleets.js` `/overview` 的 `openDecisions: {count, top}` 改为 `openDecisions: number` 并把 top 另置字段（如 `topDecision`），**或**反之，三处同形。
- [ ] 3.2 前端 `OverviewFleet.openDecisions` 类型随之改；`TeamsOverviewBoard` 排序 `x.b?.openDecisions ?? x.f.openDecisions ?? 0` 确认读到同形不再 NaN/0。
- [ ] 3.3 自证：`grep -rn "openDecisions" server/routes/fleets.js web/src/components/fleet` 三处同形一致。

## 4. 验收

- [ ] 4.1 真机 ego：`/fleets` 综合看板「总计」与「异常/等你拍板」口径一致（同覆盖范围），82 支时异常数覆盖全部或显式标注未覆盖。
- [ ] 4.2 负例：第 60 支制造唯一异常 → 看板不漏（或标注未覆盖），绝不显示「异常 0」当结论。
- [ ] 4.3 源失败（模拟 overview 500）→ 摘要条「异常统计不可用」+ 重试，无确定 0。