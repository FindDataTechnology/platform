# Tasks

## 1. 写入面校验占位符

- [x] 1.1 `cron.js` 的 `addJob`/`updateJob`：校验 `prompt`——除 `{{fleetContext}}`、`{{fleetEdgeContext}}` 外出现任何 `{{…}}` 即抛结构化错误（400，点名非法占位符）。验证：`prompt` 含 `{{PACK_ID:<slug>}}` → 400 并点名；含 `{{fleetContext}}` → 通过。（实现 `server/prompt-placeholders.js`；cron.js `addJob`/`updateJob` 调用 `assertPromptPlaceholders`；tool 岗 prompt 是 JSON 参数、不插值，豁免。）
- [x] 1.2 复用/导出该校验给 fleet cadence 写入面（`server/fleet-architect.js` / fleet-template 写入路径）。
- [x] 1.3 接棒/派发把失败文案写进下游 prompt 的路径：同过校验或按字面转义，阻断扩散。验证：上游失败文案含 `{{…}}` 时不会原样进入下游 prompt 导致下一轮死。（handoff/fanout 与 webhook 唤醒用 `escapePromptPlaceholders` 按字面转义。）

## 2. 验收

- [x] 2.1 红绿对照：先写「含非法 `{{…}}` 的 prompt 被接受并在运行时死」的失败用例，再修到绿（写入即 400）。（`scripts/test-cron-prompt-placeholders.mjs`：修复前 `addJob` 接受 `{{PACK_ID:abc}}`，修复后同一用例拒绝并点名；全套 9/9 绿。）
- [ ] 2.2 真机：复现那条 25 连败任务的 prompt（`{{PACK_ID:<slug>}}`）在编辑面保存被拒并给可读原因；修正后任务正常跑。附证据。
  - **BLOCKED（2026-12-04）：修复不在任何已部署镜像中，无法用 live cell 的 HTTP 编辑面验证 400。** 在役 `deploy/platform` 镜像 baseCommit `3125990a0`（2026-12-03 19:25）早于修复 commit `67e6d5995`；pod 内 `/app/server/prompt-placeholders.js` 不存在、`/app/cron.js` 中 `assertPromptPlaceholders` 命中 0 次 ⇒ 线上编辑面当前仍接受非法占位符（bug 仍 live）。**不强勾。**
  - **已做的 live 证据（真实记录 + 逐字节修复代码）**：把 `server/prompt-placeholders.js`（sha256 `de62fd75…`，与 gitee/main 逐字节一致）拷进在役 pod（`platform-869996f864-gjt27` -c platform），针对 cell `1da519d4c1c0bf89` 的 `fleets.db` 真实成员 `m_1794920316854_c3gkf9`（设计岗，fleet `fleet_1794920316854_r3th5j`）的 `cadence.promptTemplate`（334 字符，含 `{{PACK_ID:<slug>}}` 与合法 `{{fleetContext}}`）求值：`unknownPromptPlaceholders` 仅返回 `["{{PACK_ID:<slug>}}"]`；`assertPromptPlaceholders` 抛 `prompt contains unknown placeholder "{{PACK_ID:<slug>}}" — the runtime only expands {{provider}}, {{model}}, {{fleetContext}}, {{fleetEdgeContext}}; remove it or escape it literally`。即修复对真实死巡检记录正确拒绝并点名，且不误伤合法 `{{fleetContext}}`。用完已删 `/tmp/ph-fixed.js`。
  - **为何未部署验证**：出片须把 gitee/main HEAD（`9e3c51a75`）整片滚上产（距在役基线 **59 个提交**，含其他域在途工作）；且公开快照当前被一条无关的泄露闸冲突冻结——`server/web-fetch.test.js:29` 的裸 `100.64.0.1`（另一域 SSRF 测试）命中 tailnet-IP 禁品规则。解除要么改那份他域测试字面量、要么改出片脚本 ALLOWED 表，均属跨域/共用资源改动；且此刻另一会话正在向 gitee/main 提交。按「动共用资源 surface 回来」不擅自整片滚版。
  - **解除路径（交下一棒）**：① 修复泄露闸冲突（`100.64.0.1` → 仍在 CGNAT `100.64.0.0/10` 内的非哨兵值，如 `100.65.0.1`，保持测试语义）；② `make-public-snapshot --ref gitee/main --stack <platform>` 叠提交出片；③ relay 待 ccr 可见后 bump `fd-infra-deploy/all-services/prod/platform.yaml` + `platform-demo.yaml`；④ ArgoCD 滚完后在新 pod 跑真实 `PATCH /api/cron/<id>` 观察 400；⑤ 通过后勾 2.2 再 strict validate + archive。
