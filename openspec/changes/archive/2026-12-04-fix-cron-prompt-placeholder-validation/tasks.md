# Tasks

## 1. 写入面校验占位符

- [x] 1.1 `cron.js` 的 `addJob`/`updateJob`：校验 `prompt`——除 `{{fleetContext}}`、`{{fleetEdgeContext}}` 外出现任何 `{{…}}` 即抛结构化错误（400，点名非法占位符）。验证：`prompt` 含 `{{PACK_ID:<slug>}}` → 400 并点名；含 `{{fleetContext}}` → 通过。（实现 `server/prompt-placeholders.js`；cron.js `addJob`/`updateJob` 调用 `assertPromptPlaceholders`；tool 岗 prompt 是 JSON 参数、不插值，豁免。）
- [x] 1.2 复用/导出该校验给 fleet cadence 写入面（`server/fleet-architect.js` / fleet-template 写入路径）。
- [x] 1.3 接棒/派发把失败文案写进下游 prompt 的路径：同过校验或按字面转义，阻断扩散。验证：上游失败文案含 `{{…}}` 时不会原样进入下游 prompt 导致下一轮死。（handoff/fanout 与 webhook 唤醒用 `escapePromptPlaceholders` 按字面转义。）

## 2. 验收

- [x] 2.1 红绿对照：先写「含非法 `{{…}}` 的 prompt 被接受并在运行时死」的失败用例，再修到绿（写入即 400）。（`scripts/test-cron-prompt-placeholders.mjs`：修复前 `addJob` 接受 `{{PACK_ID:abc}}`，修复后同一用例拒绝并点名；全套 9/9 绿。）
- [x] 2.2 真机（2026-12-04，已上产）：在役镜像 `ccr.../law-bench/platform:sha-8abb114`（`BUILD-INFO.json` baseCommit `0e48a6141`，修复 `67e6d5995` 是其祖先），pod `platform-6cc5ddc4bc-jhcvd` 3/3 Running（fd-prod）。以 real 身份 `aloadtree@gmail.com`（ego-browser 复用登录态，`/api/auth/me` 回 `{email:"aloadtree@gmail.com",isAdmin:true}`）对真实 active 舰队 `fleet_1792727750952_9ik9fj` 成员 `m_1792727750952_9wc5w7` 发 `PATCH /api/fleets/:id/members/:mid`：
  - 非法 `{{PACK_ID:abc}}`（追加到现有 prompt）→ **HTTP 400**，body `{"error":"cadence.promptTemplate: prompt contains unknown placeholder \"{{PACK_ID:abc}}\" — the runtime only expands {{provider}}, {{model}}, {{fleetContext}}, {{fleetEdgeContext}}; remove it or escape it literally"}`（点名占位符，且该写被拒、member cadence 未变）。
  - 合法 `{{fleetContext}}`（回写成员当前 cadence 原值）→ **HTTP 200**，member.cadence 保持 `0 8 * * *` / 原 prompt 不变。
  - 结论：编辑面在写入口即拒绝未知占位符并给可读原因，合法占位符不误伤；上线修复生效。
