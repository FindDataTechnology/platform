# Tasks

## 1. 策展板合并兩份用量

- [ ] 1.1 `gateway/index.js` 新增 `/api/ops/usage-union`（或复用既有 `/api/ops/pack-usage` 结构，额外 join 萬星 `turns7d`）：
  - 先按既有逻辑聚合各 cell `pack_usage_events`（chat 车道）。
  - 再拉萬星 `/api/wanxing/v1/agents`（或内部 `store.turns7dBySlug()`），按 pack id/slug join，把 `turns7d` 加到每条 row 的 `wanxingTurns7d` 字段。
  - 返回合并后的 rows（含 `chatTurns`、`wanxingTurns7d`、`totalTurns`）。验证：一条仅有萬星用量的 pack 在返回里 `chatTurns=0, wanxingTurns7d>0, totalTurns>0`。
- [ ] 1.2 `CurateView.tsx` 改用新端点；展示列改为三列（`chatTurns` / `wanxingTurns7d` / `totalTurns`），或保留单列但把 `totalTurns` 作判据；去掉「近 7 天无用量记录」的误导文案。验证：有萬星用量的 pack 不再显示「无用量」。

## 2. 验收

- [ ] 2.1 单测/组件测：构造「仅萬星有量、chat 无量」的 pack，断言策展板行 `totalTurns > 0`。
- [ ] 2.2 真机：运营者打开策展板，某 pack `chatTurns=0, wanxingTurns7d=5` → 显示 `5` 而非「无用量记录」；附证据。
