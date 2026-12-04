# Proposal

## Why

studio cast（cell 组装发布）成功后不触发机器面再导出，违背 D2/D3「发布事件触发再生成」：

- HTTP `POST /api/packs` 成功调 `onPublished → plazaExport.trigger()`（`facet/index.js:202-214`）。
- 但 `registerStudioRoutes(app, …)` 在 `plazaExport` 定义**之前**注册且未传 `onPublished`（`facet/index.js:179` vs `:192`）；studio 的进程内 publisher 直接 `registry.publish(...)`（`facet/studio.js:97-98`），无导出钩子。
- `onChange: () => plazaExport.trigger()`（`facet/index.js:352`，4a 于 `8bec0b3d6` 为 facade/anchor **源**变化加的）挂在 `initSupplyCatalog` 的 supply-source 上（`supply-catalog.js:716/746`、`:1144-1159`），**不覆盖 registry.publish**。
- 结果：cast 出的 pack 要等周期导出（默认 `86400s`，`facet/index.js:198`）才进 `catalog.json/llms.txt/marketplace.json`，机器面可陈旧至 24h。cast 是创作漏斗终点的发布，这条事件链不应断。

（注：另一条「studio cast 绕过 mayPublish 身份闸」在现网 **不成立**——prod `PACK_ACCESS_MODE="open"`（facet.yaml:250，M5.2 开门「任意登录用户可发布」），两条路径都允许；仅 closed 模式才有差异，不立项。）

## What Changes

- 把 `startExportSchedule` 提前到 `registerStudioRoutes` 之前，`registerStudioRoutes` 接 `onPublished` 并在 publish 成功后调用 `onPublished()`；或 studio publisher 发布成功后直接调同一 `plazaExport.trigger()`。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。实现 D2/D3 的发布事件再生成，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `facet/index.js`（注册顺序/钩子）、`facet/studio.js`（publish 成功后调 trigger）。
- 影响人群：机器面/AI 读者（cast 发布的 pack 陈旧至 24h）。

**Non-goals**：不改 HTTP 发布路径（已接 onPublished）；不立 open/closed 身份差异。
