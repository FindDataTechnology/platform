# Proposal

## Why

facade 物种在机器面上系统性漂移：静态目录报 0，实时目录有 32（D1「零漂移」/F0 五物种「真源入脊柱」做偏）：

- 机器面 `catalog.json` / `generated/counts.json` 的 `facades` = **0**（`stale:false`, generatedAt 2026-12-04），而同一进程 `/api/facades-catalog` 返回 **32** 个公开 facade。
- `scripts/plaza-export.mjs:748` 用 `materials.filter(category==="facade").length` 生成计数、`:1167` 从 `/api/facades-catalog` 取源。
- 导出触发只接 **pack 发布**：`facet/index.js:192-214` 的 `onPublished: () => plazaExport.trigger()` + 周期 86400s；萬星实例/Facade 变化走 `lib/supply-instance-report.js`（只 POST 脊柱 instances），**不触发**导出。冷启动时源未就绪则长期 0，且不自标 stale。
- 真机：`/api/supply-export-owner` `lastRun.why=boot, stale:false`。

属 D1 零漂移与 F0 五物种的实质缺口，非已推的 marketplace/素材页守卫可覆盖。

## What Changes

- 把「实例回报 / facade 源变化」接入导出触发（debounced `plazaExport.trigger()`），或至少在 `/api/facades-catalog` 计数 ≠ 静态计数时把机器面标 `stale` 并如实呈现。
- 需裁定：日更窗口内「有界漂移」是否可接受；不可接受则须事件驱动。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。实现 D1/F0 的零漂移，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `facet/index.js`（触发接线）、`lib/supply-instance-report.js`/`server/routes/wanxing-fleet.js`（触发点）、`scripts/plaza-export.mjs`（stale 判定）。
- 影响人群：机器面/AI 读者（看到 0 facade 即五物种缺一）。

**Non-goals**：不改其它物种导出；不改实例回报语义。
