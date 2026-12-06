# Tasks

## 1. present-empty 不回落

- [x] 1.1 `dsh-profile-template/platform-tool-scope.js:121/195`：改用 `Object.hasOwn(raw?.byPreset ?? {}, presetId)` 判 section 存在；存在则以其 `mcpTools` 为准（含空面=闭包/deny），只有缺失才 `?? normalizeMcpTools(raw?.mcpTools)`。验证：空面 preset 的 guard 返回拒绝，不再拿到并集。
- [x] 1.2 `dsh-profile.js` 写侧：空面写入语义与读侧对齐（显式空=闭包），注释说明。
- [x] 1.3 负例单测：present-but-empty preset 调 `mcpToolGuardReasonFor` 对并集工具必须返回 reason（拒），对空面自身一致。

## 2. 验收

- [x] 2.1 真机：对 live `tool-filter.json` 复跑 bridge，`intro-guide` 不再放行 fd-open-data/chatwoot/fleet 工具；`inv-grade-auditor` 不变。
- [x] 2.2 发一轮对话确认 publicFacing persona 实际看不到内部工具。附证据。
