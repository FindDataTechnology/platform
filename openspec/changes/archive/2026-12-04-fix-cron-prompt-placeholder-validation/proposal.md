# Proposal

## Why

任务提示词里的未知 `{{…}}` 占位符在写入面不校验，运行时却按模板插值（只认 `provider, model` 与 `{{fleetContext}}/{{fleetEdgeContext}}`），于是任何残留的 `{{…}}` 让整轮直接失败——且沿接棒/派发链**扩散**：

- `cron.js:720` 的 `addJob` 只校验 `prompt` 是非空字符串；`cron.js:479-480` 的 `composeFleetPrompt` 只展开 `{{fleetContext}}/{{fleetEdgeContext}}`；`server/fleet-template.js` 的 `PLACEHOLDER_RE` 只认 `${param}`，不覆盖 `{{…}}`。
- 真机：`m_1794920316854_c3gkf9`（`inv-forge-designer`）自 2026-11-17 到 12-04 连续 **25 次**失败：`malformed prompt variable reference "{{PACK_ID:<slug>}}"`；同族 `{{cwd}}` 一次波及 13 成员 29 轮。
- 传染：失败文案被接棒/派发通道原样写进下游任务提示词，下游继续同样失败。

这是确定性死巡检（不是偶发），且会自我扩散。

## What Changes

- 在 `addJob`/`updateJob`（`cron.js`）与 fleet cadence 写入面校验 `prompt`：除 `{{fleetContext}}`、`{{fleetEdgeContext}}` 外，出现任何 `{{…}}` 即抛结构化错误（400）——或按字面转义，二选一，建议拒绝。
- 接棒/派发把失败文案写入下游 prompt 的路径同样过这道校验/转义，避免扩散。
- 补红绿测试：合法占位符通过、非法占位符 400。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。实现既有 `agent-scheduling-tools` / cron 提示词契约的写入校验，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `cron.js`（addJob/updateJob/composeFleetPrompt）、fleet cadence 写入面、接棒/派发写 prompt 的路径。
- 影响人群：所有 cron/舰队任务作者；死巡检任务的运维。

**Non-goals**：不改 `{{fleetContext}}/{{fleetEdgeContext}}` 的展开逻辑；不引入新的模板变量。
