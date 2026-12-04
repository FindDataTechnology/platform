# Tasks

## 1. 接入触发或标 stale

- [ ] 1.1 在实例回报 / facade 源变化处 debounced 触发 `plazaExport.trigger()`（参照 `onPublished`），或让导出在 `/api/facades-catalog` 计数 ≠ 静态计数时把产出标 `stale:true` 并在机器面如实呈现。验证：新部署一个 facade 后机器面 facades 计数不再是 0 或明确 stale。
- [ ] 1.2 冷启动：源未就绪时不产出「0 且 stale:false」的假新鲜，标 stale 或保留旧快照并标旧。
- [ ] 1.3 裁定「日更窗口有界漂移」是否可接受；不可接受则事件驱动。

## 2. 验收

- [ ] 2.1 真机：`/catalog.json` 的 facades 计数 == `/api/facades-catalog` 数，或机器面 stale 标记真实反映。
- [ ] 2.2 红绿对照：0-vs-32 场景先红后绿。
