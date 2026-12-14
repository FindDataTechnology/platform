# Design

## Context

See proposal.md — Why. Constraints and reuse points, from the three precedents:

- **facet 已有落点机制**：`facet install` 的 `writeSkillSnapshot`（→ catalog `skillsDir`）+ `writeModuleSnapshot`（→ `commandsDir`/`rulesDir`/`subagentsDir`/`instructionsFile`，受管块）+ `writeMcpConfig`（→ `mcpFile`），每字节进 applied-ledger，`facet uninstall` 精确还原。catalog（`lib/harness-catalog.json`）已按 harness 声明这些落点。**本 change 不新造落点，只把"能力包"喂进这条既有 pipeline。**
- **永忆 `yongyi connect` 是形态范本**：一条命令做 MCP+hook+受管块+身份；受管块 upsert/remove 是纯函数、字节精确（`managed-block.ts`）。我们复用"受管块 + applied-ledger"纪律，但 **hooks 不进 v1**。
- **openspec 是"随包发 tap 模板 + 外部 `skills` 包装填"范本**。我们不引外部 `skills` 包（facet 自己的 catalog/landing 已覆盖），保持零外部依赖。
- **`facet-pack-builder` 是 skill 质量范本**：手写、整条链路、可操作。

## Goals / Non-Goals

**Goals**
- 第一方能力 pack（facet-guide / tide-guide）随 CLI 发，`facet connect <harness>` 一条命令装进目标 harness 落点。
- 机制通用：新能力 = 新 pack 目录，落点自动吸收。
- 受管块 + applied-ledger：干净卸载，不误删用户内容（硬不变量）。

**Non-Goals**
- **不实现 hooks**（第二阶段，见下 D4）。v1 不写任何 hook 配置。
- 不从 `--help` 自动生成 skill（薄）；capability SKILL.md 手写。
- 不引入外部 `skills` npm 包 / 新落点机制 / 第二条安装路径。
- 不改 dashboard（它继续存在；本 change 让"不依赖 dashboard"也成立，而非取代它）。

## D1. 能力 = 一个 pack

`packs/facet-guide/manifest.json` + `skills/use-facet/SKILL.md`；`packs/tide-guide/…`。与市场 pack 同 schema（manifest 的 `skills` / 可选 `commands` / `mcpServers` 引用）。第一方包随 `facet` CLI 的 npm `files` 一起发（离线可用，无需市场往返）。

- 装法：`facet connect <harness>` 内部对每个第一方能力 pack 调既有 `install` 内核（`writeSkillSnapshot` + `writeModuleSnapshot` + 可选 `writeMcpConfig`），目标 harness = connect 的 harness。
- 也可显式：`facet install packs/facet-guide --target <t>`（同一内核，便于调试/单装）。
- "兼容新 pack"：新能力只是新增 `packs/<name>/`；connect 的第一方清单是一份可迭代的列表，新增即生效；用户也可 `facet connect --with <packRef>` 追加。

## D2. 落点 = catalog 已声明的 kind（不新造）

复用 `moduleTarget(harness, kind)` 的既有落点（skillsDir/commandsDir/rulesDir/subagentsDir/instructionsFile/mcpFile）。每 pack 每 kind 一个受管块（marker 带 packId），两 pack 同文件不互相覆盖（`writeModuleSnapshot` 已如此）。applied-ledger 记 (harness, kind, path, hash, marker, packId, version)，卸载只撤这些字节。

## D3. `facet connect <harness>` 的增强（不破既有）

今天是铸键 + 可选挂 MCP。本 change 在"挂 MCP"之后追加一步：把第一方能力 pack 装进该 harness。**不装也照常**（若能力包缺失/不支持该 harness → 如实报 skipped，不假装）。`facet connect --no-guides` 可跳过能力包（只想铸键的场景）。

## D4. hooks = 第二阶段（本 change 明记边界）

v1 不写任何 hook。第二阶段（独立 change）的形态记在此供后续对齐：新增 module kind `hooks`，按 catalog 每 harness 声明的 hook 落点写**命令型 hook 条目**（形如 `{matcher, hooks:[{type:"command", command:"<cli> <sub>", timeout}]}`），且 **per-harness schema 必须逐家核实**——永忆实测 zcode 须 `hooks.events.<Event>`，写 `hooks.<Event>` 静默禁用全部 hook（包括别的工具装的）。hooks 执行代码 = 安全面，故独立门、独立验收（真机跑一次 hook 触发）。

## D5. 能力 skill 的内容准则

每个 SKILL.md：这个面是什么、在 harness 里怎么用（真实 CLI 命令 / MCP 工具名）、典型任务（"装一个市场包"、"派一个 tide 波次并看进度"、"用 Steel 验一个页面"）、何时触发（description 写清触发词）。手写，质量对齐 `facet-pack-builder`。

## Risks / Trade-offs

- **受管块污染用户文件**：硬不变量——块外字节逐字节保留；卸载字节精确还原（沿用现有 ledger + yongyi 的 managed-block 纪律）。测试须覆盖"块前块后用户内容不变"。
- **能力 skill 与真实 CLI 漂移**：skill 里写死命令；命令改了 skill 不跟上就误导 agent。缓解：skill 只引用稳定命令面（`facet install/connect`、`tide dispatch/status`、MCP 工具名），并为关键命令加一个"skill 引用的命令仍在 `--help`"的机检（轻量，可放 CI）。
- **connect 变重**：默认装能力包会让 `facet connect` 写更多文件；提供 `--no-guides` 逃生；报告逐项列 status。
- **harness 不支持某 kind**：catalog 未声明落点 → 如实 skipped，不猜路径（既有 honesty 姿态）。

## Migration

纯增量：`facet connect` 既有行为不变（只多装能力包，可 `--no-guides` 关）。新 pack 不动市场数据。回滚 = 不装 / `facet uninstall` 精确撤。
