# Proposal

## Why

谦面的多 harness 适配在安装面已铺开（harness-catalog 14 个 harness、facet CLI 可把 pack 装进各家），但**执行面只通了 3/14**（dsh、claude-code、cursor）。catalog 里 11 个 harness 的 `execute` 为空（无 adapter、无 layout）：平台 cell 的岗位轮、舰队成员、serving 部署都驱动不了这些 harness——用户把 pack 装进了某家 harness，但平台既不能以该 harness 跑岗位，也不能声明该 harness 做部署。`honor-declared-execution-harness`（在途）已把「声明不被托管必须结构化拒绝」的门控补上；现在缺的是把托管集合真正铺宽。

ACP（Agent Client Protocol，Zed + JetBrains 背书，官方目录 40+ agent）是杠杆：runner 已有 ACP adapter（`agent-runner/harness/acp.js`，与 claude-code 同一通道），接一个 ACP 化的 harness = catalog 登记 + allowlist 一行 + rig 真跑出 evidence。官方目录已确认现成适配的三个恰好是 catalog 里 install=full、社区最大的三家：Codex（`codex-acp` adapter）、Gemini CLI（`gemini --acp`）、Kimi CLI（`kimi acp`，对应 catalog 缺的 kimi 条目则先补 catalog）。

## What Changes

- **harness-catalog 执行面登记**：为 `codex`、`gemini-cli` 补 `execute` 段（adapter=acp、layout=claude-code 同族 → codex 用 AGENTS.md/gemini 用 GEMINI.md 的 layout 差异由 layout 名承载）；`hermes` 按其 ACP 适配器实际形态登记。新增 `kimi` 条目（install 面 + execute 面，若其 install 目录可核）。
- **runner 侧 allowlist 与部署配置**：`AGENT_RUNNER_ACP_COMMANDS` 部署配置加入这三个 harness 的启动命令映射（runner 侧配置，不改 descriptor 契约）。
- **layout 物化的第二/第三种 layout**：`compose-acp.js` 目前只有 claude-code layout 分支；codex/gemini 的 instructions 落位文件（`AGENTS.md` / `GEMINI.md`）与 commands 落位目录走 `harness-catalog` 的 `install.*` 声明（`moduleTarget` 已有该机制），layout 实现按 catalog 声明落位，不为每家 harness 写硬编码分支。
- **验证与 evidence**：`scripts/verify-harness-matrix.mjs` 的 HEADLESS 表已有这三家的 CLI turn 参数；执行面验收复用 `probe-harness-adapter-live.mjs` 的 ACP 通道加对应 harness，写回 `evidence/harness-verification.json`，再同步 `harness-catalog.json` 的 `verified.execute`（带 at/evidence，遵守现有 pin 测试）。
- **诚实降级不变**：`perSessionPersona` / `liveModelSwitch` 等能力位按各家 ACP 适配器如实声明；不支持的走既有结构化错误（`harness_not_hosted_here`、capability structured error），不用宿主默认执行器代跑。

## Capabilities

### New Capabilities

（无——本 change 全部落进既有能力。）

### Modified Capabilities

- **`harness-catalog`**：ADDED——执行面登记的形状要求（execute 段的字段纪律：adapter/layout/names 与 verified 的 at/evidence 配对；execute 与 install 分开验证，install=full 不推定 execute）。
- **`harness-adapter`**：ADDED——ACP 执行面覆盖要求：catalog 声明 `execute.adapter=acp` 的 harness，runner 的 allowlist 映射、workspace 物化（layout 落位 + 模块落位）与 adapter 通道三者必须同时存在且由同一 catalog 记录驱动；缺任一处的 harness MUST NOT 出现在 heartbeat 托管集合里（托管 = 三者齐备，不是 adapter 名字存在）。

## Impact

- **代码**：`lib/harness-catalog.json`（+kimi 条目、codex/gemini-cli/hermes 的 execute 段）、`agent-runner/compose-acp.js`（layout 物化按 catalog install 声明泛化）、`agent-runner/harness/registry.js`（无接口变化，allowlist 驱动）、`scripts/verify-harness-matrix.mjs` / `scripts/probe-harness-adapter-live.mjs`（加三家的执行面通道）、`lib/harness-catalog.test.js`（不变量：execute=acp ⇒ 三件套齐备）。
- **部署**：`AGENT_RUNNER_ACP_COMMANDS` 生产值加三行（部署仓 env，非本仓代码）。
- **兼容**：零破坏——既有 dsh/claude-code/cursor 路径不动；未接 harness 的拒绝行为由在途 `honor-declared-execution-harness` 保障，本 change 只做加法。
- **验证前提**：`criterion-must-fire-on-real-data`——执行面 verified 必须来自 rig 真跑（真 turn 调 facet MCP 工具 + 双读数），不以「命令能起」代替；三家中任一家 rig 不可跑（无凭据/二进制不可得）时，如实留 `verified.execute=null` 并记 blocker，不虚报。
- **依赖**：与在途 `honor-declared-execution-harness`（门控）、`give-acp-members-fleet-tools`（ACP 成员工具面对等）、`preserve-acp-workspace-agent-writes`（工作区保全）正交且互补——本 change 铺宽托管集合后，那三条的对等/门控语义自动覆盖新 harness。
- **非目标**：不接 qwen/opencode/trae/qoder/pi/openclaw/zcode/workbuddy 的执行面（不在官方 ACP 目录，CLI passthrough 是另一条通道，留给后续 change）；不做 persona 保真契约的新条款（管理块物化已由 `preserve-acp-workspace-agent-writes` 覆盖）；不改 pack manifest 契约。
