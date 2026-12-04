# Proposal

## Why

两张互不 union 的「用量」台账，导致策展板把「另一条车道有量」显示成「近 7 天无用量记录」：

- 谦面策展板 `getPackUsageBoard()`（`CurateView.tsx:71`）→ `gateway/index.js:1605`，只读各 cell 的 `pack_usage_events`（壹座 chat 车道）。
- 萬星目录热度 `turns7d`（`a2a.js:1180`）来自 `wanxing_usage`（api+chat 双车道，M4②）。
- 策展板 `CurateView.tsx:534`：`usage ? … : t("facetCurate.usageNone")`，文案「近 7 天无用量记录 / No usage recorded」。一条只经萬星 A2A/embed 或只经 facet CLI/MCP 使用的 pack，在策展板会显示「无用量」，而它在目录热度 `turns7d>0`。没有任何一处做两者 union。

运营者用这份残缺台账做 featured/品类决策，会把实际有外部流量的 pack 判成冷门。

## What Changes

策展板口径改为 union：读取萬星 `turns7d`（按 pack/slug join），与壹座 `pack_usage_events` 合并展示；至少在「无用量」旁注明「仅统计壹座对话车道」。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。实现 `facet-wanxing-roadmap.md` M4② 与 `pack-usage-telemetry` 的口径一致要求，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `facet/web/src/CurateView.tsx`、`gateway/index.js`（或新增 `/api/ops/usage-union` 统一端点）。
- 影响人群：做 featured/品类决策的运营者。
