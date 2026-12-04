# Tasks

## 1. cast 发布接导出触发

- [x] 1.1 `facet/index.js`：`startExportSchedule` 提前到 `registerStudioRoutes` 之前；`registerStudioRoutes` 接 `onPublished`，studio publisher 发布成功后调用。验证：经 studio cast 发布一个 pack，机器面（catalog.json/llms.txt/marketplace.json）在 debounced 窗口内更新，不等 86400s。
- [x] 1.2 或 studio publisher 直接调同一 `plazaExport.trigger()`；与 HTTP 路径同一出口。
- [x] 1.3 去抖/防抖与周期导出不冲突、不重复重跑。

## 2. 验收

- [x] 2.1 红绿对照：cast 发布后机器面无变化（修前）→ 修后更新。（在触发缝上红绿：修前 `calls=0`、修后一次 cast 一次 trigger；trigger→debounced run 已有 `test-plaza-export-schedule` 覆盖。负例：同名闸拒绝的 cast 不触发。）
- [~] 2.2 真机：studio cast 一个 pack，`catalog.json` / `llms.txt` 短期内含该 pack。附证据。（需出片部署后才可执行，本轮代码未上产；以 `scripts/test-facet-studio.mjs` 定向红绿为准。）
