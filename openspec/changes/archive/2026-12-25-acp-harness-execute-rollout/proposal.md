# Proposal

## Why

谦面的多 harness 适配在安装面已铺开（harness-catalog 14 个 harness、facet CLI 可把 pack 装进各家），但**执行面只通了 3/14**（dsh、claude-code、cursor）。catalog 里 11 个 harness 的 `execute` 为空（无 adapter、无 layout）：平台 cell 的岗位轮、舰队成员、serving 部署都驱动不了这些 harness——用户把 pack 装进了某家 harness，但平台既不能以该 harness 跑岗位，也不能声明该 harness 做部署。`honor-declared-execution-harness`（在途）已把「声明不被托管必须结构化拒绝」的门控补上；现在缺的是把托管集合真正铺宽。

ACP（Agent Client Protocol，Zed + JetBrains 背书）是杠杆：runner 已有 ACP adapter（`agent-runner/harness/acp.js`，与 claude-code 同一通道），接一个 ACP 化的 harness = catalog 登记 + allowlist 一行 + rig 真跑出 evidence。**2026-12-07 对官方目录（agentclientprotocol.com/overview/agents）全量核对：catalog 11 家未接执行的 harness 里 9 家在官方目录中**——Codex（`codex-acp`）、Gemini CLI（`gemini --acp`）、Hermes（`hermes acp`）、Kimi（`kimi acp`）、OpenCode（`opencode acp`）、OpenClaw（`openclaw acp gateway bridge`）、Pi（`pi-acp` adapter）、Qoder（`qoder --acp`，官方组织自维护 qoder-acp-demos）、Qwen Code（`qwen serve` 原生 ACP）。另 2 家有活跃社区适配器（zcode ← `zcode-acp` ★113；trae/workbuddy 仅 ★0-6 插件，质量待验）。此外**豆包 CLI（`@bytedance/doubao-cli` v2.39.2）具备 ACP agent 能力但尚不在 catalog 中**，属新增条目候选。

即 ACP 目录覆盖已接近全覆盖，「是否在目录」不再分界；真实约束是**适配器质量与 rig 真跑的可验证性**。

## What Changes

- **harness-catalog 执行面登记（按质量分两批）**：
  - **第一批（官方目录维护的适配器）**：`codex`、`gemini-cli`、`hermes`、`opencode`、`openclaw`、`pi`、`qoder`、`qwen` 补成套 `execute` 段（adapter=acp；layout 与落位由各家 catalog `install.*` 声明驱动）；新增 `kimi`（官方 `kimi acp`）与 `doubao`（`@bytedance/doubao-cli`，install 面待核）条目。
  - **第二批（社区适配器，质量待验）**：`zcode`（`zcode-acp` ★113 活跃）、`trae`、`workbuddy`——仅在 rig 真跑通过后登记 execute；不通过则如实留 blocker。
- **runner 侧 allowlist 与部署配置**：`AGENT_RUNNER_ACP_COMMANDS` 部署配置加入已登记 harness 的启动命令映射（runner 侧配置，不改 descriptor 契约）。
- **layout 物化泛化**：`compose-acp.js` 目前只有 claude-code layout 分支；各家 instructions 落位文件（`AGENTS.md` / `GEMINI.md` 等）与 commands 落位目录走 `harness-catalog` 的 `install.*` 声明（`moduleTarget` 已有该机制），layout 实现按 catalog 声明落位，不为每家 harness 写硬编码分支。
- **验证与 evidence**：执行面验收复用 `probe-harness-adapter-live.mjs` 的 ACP 通道逐家跑（真 turn 调 facet MCP + 双读数），写回 `evidence/harness-verification.json`，再同步 `harness-catalog.json` 的 `verified.execute`（带 at/evidence，遵守现有 pin 测试）。
- **诚实降级不变**：`perSessionPersona` / `liveModelSwitch` 等能力位按各家 ACP 适配器如实声明；不支持的走既有结构化错误（`harness_not_hosted_here`、capability structured error），不用宿主默认执行器代跑。

## Capabilities

### New Capabilities

（无——本 change 全部落进既有能力。）

### Modified Capabilities

- **`harness-catalog`**：ADDED——执行面登记的形状要求（execute 段的字段纪律：adapter/layout/names 与 verified 的 at/evidence 配对；execute 与 install 分开验证，install=full 不推定 execute）。
- **`harness-adapter`**：ADDED——ACP 执行面覆盖要求：catalog 声明 `execute.adapter=acp` 的 harness，runner 的 allowlist 映射、workspace 物化（layout 落位 + 模块落位）与 adapter 通道三者必须同时存在且由同一 catalog 记录驱动；缺任一处的 harness MUST NOT 出现在 heartbeat 托管集合里（托管 = 三者齐备，不是 adapter 名字存在）。

## Impact

- **代码**：`lib/harness-catalog.json`（第一批 8 家 execute 段 + kimi/doubao 新条目）、`agent-runner/compose-acp.js`（layout 物化按 catalog install 声明泛化）、`agent-runner/harness/registry.js`（无接口变化，allowlist 驱动）、`scripts/probe-harness-adapter-live.mjs`（逐家执行面通道）、`lib/harness-catalog.test.js`（不变量：execute=acp ⇒ 三件套齐备）。
- **部署**：`AGENT_RUNNER_ACP_COMMANDS` 生产值加分批条目（部署仓 env，非本仓代码）。
- **兼容**：零破坏——既有 dsh/claude-code/cursor 路径不动；未接 harness 的拒绝行为由在途 `honor-declared-execution-harness` 保障，本 change 只做加法。
- **验证前提**：`criterion-must-fire-on-real-data`——执行面 verified 必须来自 rig 真跑（真 turn 调 facet MCP 工具 + 双读数），不以「命令能起」代替；某家 rig 不可跑（无凭据/二进制不可得/适配器质量不达标）时，如实留 `verified.execute=null` 并记 blocker，不虚报。第一批不保证批次内逐家全绿，按家写实。
- **依赖**：与在途 `honor-declared-execution-harness`（门控）、`give-acp-members-fleet-tools`（ACP 成员工具面对等）、`preserve-acp-workspace-agent-writes`（工作区保全）正交且互补——本 change 铺宽托管集合后，那三条的对等/门控语义自动覆盖新 harness。
- **非目标**：不改 pack manifest 契约；不做 persona 保真契约新条款（管理块物化已由 `preserve-acp-workspace-agent-writes` 覆盖）；不实现 CLI passthrough 通道（若某家适配器最终不可用，那家转 passthrough 另立 change）。
