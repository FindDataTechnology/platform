## Why

`agent-personal-deputy` 的规格写着「审计官的工具面 SHALL 只含读取与结构化结论提交，MUST NOT 含任何写动作」。生产上这条**从未成立过**，2026-11-12 实测由审计官自报工具清单确认：它手上同时有 `cron_create/cron_update/cron_delete`、`pack_publish/pack_visibility`、`delegate_task`、`submit_proposal/bill_event/run_reconciliation`、`memory_write_page` 等写面。

根因不是"漏存了一个字段"，是**收窄链对 custom preset 全程失效**（四层各自实测）：

1. `user_presets.mcp_servers` 在 `deriveScope` 里是**加性**的 —— keep 集 = 全部 mcp.json 服务器 ∪ `PACK_BASELINE_MCP` ∪ 声明项，声明永远删不掉任何服务器（生产日志：幕僚长 keeping 12）；
2. `writeMemberMcpPatch` 的 `faceForPreset` 只由 `faceForPresetFromPacks(installedPacks, preset)` 供，custom preset 不在 installed packs 里 ⇒ 返回 null ⇒ 不 trim；
3. `tool-filter.json` 的 `byPreset` 只由 `packPersonaToolFaces()` 从已装 pack 写，custom preset 没有条目 ⇒ `readMcpToolFilterFor("user.preset-8")` 回落到整机空 map ⇒ 工具级零过滤；
4. 建岗时 `validateAuditorToolFace` 只做**保存期**校验（`routes/fleets.js`），`createMember` 不落 `toolFace`，且 `grep toolFace` 在 `dsh-profile.js` 与 worker 侧零读者。

后果不是体验问题：审计官是「人负责意图、AI 执行」这条链上唯一必须由人守住的位置（它的职责是**阻止代理自我强化**）。一个既能发定时任务、又能发布 pack、又能改账本的审计官，是**多一个要被审计的演员**，不是一道检查。

## What Changes

- **审计官的完整面由服务端派生，不由预设声明**。`lib/auditor-tool-face.js` 新增 `AUDITOR_TOOL_FACE`（服务器 → 允许工具名的静态映射，单一真源，与既有 `AUDITOR_ALLOWED_TOOLS` 一致并由既有挂载测试钉住）。审计官岗位的组合期**不再走** custom preset 的加性推导：服务器集合 = 该映射里带 ≥1 个允许工具的服务器；工具集合 = 允许工具 ∩ 实际挂载。
- **收窄必须包住在役岗位**。生产上有一个审计岗每天都在跑（`评测舰队` 的 `审计岗`，每日 cadence，其 prompt 明写要调 `report_status` 报三态裁决，已有 5 条真实报数）。旧允许清单**漏了 `report_status`** —— 因为那份清单从未在运行时执行，所以这个缺口一直不可见。派生面把它补齐，并新增一条"在役审计岗必需工具 ⊆ 面"的断言：任何一次收窄若会把在跑的生产岗位打死，测试必须变红。
- **两处接线**（都是既有接缝，不新造机制）：
  - `server.js` 的 `composeMemberMcpPatch` 里，`faceForPreset` 增加 auditior 分支 —— 该 preset 命中的岗位 `targetKind === "auditor"` 时返回 `AUDITOR_TOOL_FACE`，`writeMemberMcpPatch` 已支持"face 即白名单"的既有语义，无需改写入器；
  - `dsh-profile.js` 的 `packPersonaToolFaces()` 扩为也收审计官岗位，把 `AUDITOR_TOOL_FACE` 写进 `tool-filter.json` 的 `byPreset[<preset>]`，让 `applyMcpToolRestrict(agentCtx, presetId)` 在 roster 上真收窄（含 register-shadow 层）。
- **默认行为逐字节不变**：非审计官岗位走原路；`AUDITOR_TOOL_FACE` 为空/不可解析时回落现状（fail-open，与 `faceForPreset` 现有注释的纪律一致）；未设审计官岗位的 cell 不产生任何新条目。
- **判据可机器验**：新增一条真机断言 —— 审计官回合可见工具集 ⊆ `AUDITOR_TOOL_FACE` 的工具全集，且**不含** `cron_*` / `pack_*` / `delegate_task` / `submit_proposal` / `memory_write_page`；跨 cell 生效（不依赖某一份 preset 的手工配置）。
- **不做**：不回执链路（`/dispatch` initiator 不对称）、不改进料管线、不改 custom preset 的加性语义（12 个既有预设依赖它，改语义会静默砍掉幕僚长的 `fleet`/`fd-memory`）、不开 `FULL_MODE_TOOL_SCOPE`。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `agent-personal-deputy`: 「审计官以受限工具面输出三态结论」这条要求从**声明期约束**升级为**组合期强制** —— 审计官可见的服务器与工具由服务端单源派生，MUST NOT 依赖岗位声明、预设配置或保存期校验；并新增"禁用工具在任何 cell 上都不可见"的判据场景。
- `pack-agent-scoping`: 补一条定制预设置的收窄出口 —— 声明为审计官面的岗位，其组合得到的服务器集合是白名单而非加性并集；其余 custom preset 的加性语义保持不变（明确写成不变量，防止后来者顺手改成减法）。

## Impact

- **代码**：`lib/auditor-tool-face.js`（新增派生映射）、`server.js`（`composeMemberMcpPatch` 的 `faceForPreset` 分支）、`dsh-profile.js`（`packPersonaToolFaces` 扩源）。
- **测试**：`lib/auditor-tool-face.test.js` 扩派生面断言；`scripts/test-auditor-tool-mounting.mjs` 复用为"映射里的名字必须已挂载"；新增一条组合期断言（审计官 patch 的服务器数 = 映射里的服务器数）。
- **生产**：下一次平台镜像滚动后，所有 cell 的审计官自动收窄；已存在的 `user.preset-8` 不需要任何手工改配置（它声明的 `mcpServers` 从此只作为参考，不再决定面）。
- **回滚**：删除 `AUDITOR_TOOL_FACE` 的导出，两处调用点各自回落既有 `faceForPreset` 语义 —— 与改动前逐字节一致。
- **数据**：无迁移、不改表结构。
