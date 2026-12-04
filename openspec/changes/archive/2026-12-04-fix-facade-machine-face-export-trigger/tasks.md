# Tasks

## 决策

选**事件驱动**（非「标 stale 兜底」）：机器面 0 facade 是错报，不是「旧」；把它标 stale 仍让机器读者看到错误的 0。零漂移（D1）要求数追上真源，故源一变即重导。
- 1.3 裁定：**日更窗口的有界漂移不可接受**（0 vs 32 持续一天 = 五物种在机器面上缺一）。→ 事件驱动。

## 1. 接入触发或标 stale

- [x] 1.1 实例回报 / facade 源变化处 debounced 触发 `plazaExport.trigger()`：`facet/supply-catalog.js` 的 `createSource` 新增 `onChange`（按签名去重：首次落地 + 计数变化才触发，同内容 TTL 刷新不触发），`initSupplyCatalog` 透传给 facade/anchor/bench 三源，`facet/index.js` 接到 `plazaExport.trigger()`（与 `onPublished` 同一 debounced 出口）。验证：`scripts/test-supply-catalog.mjs` 新增 `source.onChange fires on first snapshot and on count change, not on identical refresh`（红绿）。
- [x] 1.2 冷启动：源未就绪时不再产出「0 且 stale:false」的假新鲜——`scripts/plaza-export.mjs` `runFresh` 在 facade/anchor 源 `source_absent` 时写 `stale:true`（counts.json）。验证：`scripts/test-plaza-export.mjs` 新增 `a species source absent marks the generation stale`（含「源在但为空 → 不 stale」负例）。
- [x] 1.3 裁定「日更窗口有界漂移」不可接受；采事件驱动（见上「决策」）。

## 2. 验收

- [x] 2.1 判据已单测红绿：源缺席 → `stale:true`；源计数变化 → 触发一次重导（同内容不触发）。真机复跑（`/catalog.json` facades == `/api/facades-catalog`）**随下次 facet 出片**观测——本次仅推源码，未出片。
- [x] 2.2 红绿对照：0-vs-32 场景先证伪（真机 `catalog.json` facades=0 / `/api/facades-catalog`=32），后由单测覆盖「源落地即重导 + 缺席标 stale」。

## 真机证伪原始输出（修复前）

```
counts.json:  "facade": 0,  "stale": false
catalog.json: counts.facades = 0; materials by category 无 facade
/api/facades-catalog: facades len = 32
/api/supply-export-owner: {"lastRun":{"why":"boot","ok":true,"generatedAt":"2026-12-04","stale":false}}
```
