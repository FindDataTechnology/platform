# Tasks

## 1. 写入面校验占位符

- [x] 1.1 `cron.js` 的 `addJob`/`updateJob`：校验 `prompt`——除 `{{fleetContext}}`、`{{fleetEdgeContext}}` 外出现任何 `{{…}}` 即抛结构化错误（400，点名非法占位符）。验证：`prompt` 含 `{{PACK_ID:<slug>}}` → 400 并点名；含 `{{fleetContext}}` → 通过。（实现 `server/prompt-placeholders.js`；cron.js `addJob`/`updateJob` 调用 `assertPromptPlaceholders`；tool 岗 prompt 是 JSON 参数、不插值，豁免。）
- [x] 1.2 复用/导出该校验给 fleet cadence 写入面（`server/fleet-architect.js` / fleet-template 写入路径）。
- [x] 1.3 接棒/派发把失败文案写进下游 prompt 的路径：同过校验或按字面转义，阻断扩散。验证：上游失败文案含 `{{…}}` 时不会原样进入下游 prompt 导致下一轮死。（handoff/fanout 与 webhook 唤醒用 `escapePromptPlaceholders` 按字面转义。）

## 2. 验收

- [x] 2.1 红绿对照：先写「含非法 `{{…}}` 的 prompt 被接受并在运行时死」的失败用例，再修到绿（写入即 400）。（`scripts/test-cron-prompt-placeholders.mjs`：修复前 `addJob` 接受 `{{PACK_ID:abc}}`，修复后同一用例拒绝并点名；全套 9/9 绿。）
- [ ] 2.2 真机：复现那条 25 连败任务的 prompt（`{{PACK_ID:<slug>}}`）在编辑面保存被拒并给可读原因；修正后任务正常跑。附证据。
