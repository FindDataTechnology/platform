# Proposal

## Why

facet / tide（以及将来的 steel 等基础设施面）今天只能经**我们自己的 dashboard** 或直接敲 CLI 来用。一个在别人的 AI harness（Claude Code / Codex / Cursor / Qwen / opencode…）里工作的 agent，手里没有"怎么用 facet 装包 / 怎么派一个 tide 波次 / 怎么验"的现成知识——除非人类先去看我们的 web 控制台。这让"换工具不换能力"断在**上手层**：可执行面（CLI + MCP）在，但 agent 不知道该怎么用。

已经有两条一手先例证明该怎么做，本 change 取其交集：

- **`facet-pack-builder`**（我们自己的）：一个手写 `SKILL.md`，把"造/发/验 facet pack"整条链路教给任何 harness；已被分发到多处（`~/.claude/skills`、`~/.agents/skills`、workbuddy 插件市场、`docs/platform-guides/skills`）。**证明：能力 skill 可行且有效。**
- **永忆 `yongyi connect <harness>`**（记忆系统）：一条命令按 harness 适配表把 **MCP 挂载 + hook + 受管纪律块（CLAUDE.md/AGENTS.md）+ 身份** 注入目标 harness，卸载按受管块字节精确还原。**证明："一键注入文件夹/config/hook"的形态成熟。**
- **openspec**：把 skill 模板随 npm 包发，用 Vercel `skills` 包装进 80+ harness。**证明：随包发 + 跨 harness 落点是标准做法。**

而 facet **自己已有一半机制**：`facet install` 的 `writeModuleSnapshot` 已经能把 4 类声明式模块（commands/rules/subagents/instructions）按 catalog 每 harness 声明的落点写成受管块，`writeSkillSnapshot` 落 skills，`writeMcpConfig` 落 MCP，applied-ledger 记每个字节供干净卸载。**缺的是两块**：(a) facet/tide 本身不是"可安装单元"；(b) hooks 不是模块 kind。

## What Changes

- **能力 = 一个 pack（机制而非特例）**：把 facet/tide 的上手知识做成**随 CLI 包发的第一方 pack**（`facet-guide`、`tide-guide`，各自含 `SKILL.md`），结构与市场 pack 同形。将来的新能力 = 新增一个 pack 目录，落点机制自动吸收——即"兼容以后新的 pack"。
- **一条命令安装全部（`facet connect <harness>`）**：`facet connect` 在既有铸键/MCP 挂载之外，把第一方能力 pack（及用户可选的能力 pack）经**同一条 `facet install` pipeline** 装进目标 harness 的 catalog 落点（skills / commands / rules / subagents / instructions）。不新增第二条安装路径。
- **skill 手写、分发通用**：能力 `SKILL.md` 手写（`facet-pack-builder` 同款质量），由通用机制分发；不从 `--help` 自动生成（那会产出薄 skills）。
- **hooks 列为第二阶段（本 change 不实现）**：v1 只落 catalog 已建模的 kind（skills/commands/rules/subagents/instructions/MCP）。hooks 执行代码、per-harness schema 有真坑（yongyi 实测：zcode 须写 `hooks.events.<Event>`，写 `hooks.<Event>` 会静默禁用全部 hook），需独立、带门的 change。本 change 在 design 里明确记录这条边界与第二阶段的形态。

## Capabilities

### New Capabilities
- `capability-skills`: 把基础设施面（facet/tide/…）的上手知识做成随 CLI 发的第一方能力 pack，经 `facet connect` 一条命令注入任意受支持 harness 的落点（skills/commands/rules/instructions），受管块 + applied-ledger 保证可干净卸载；新能力 = 新 pack，机制通用。

### Modified Capabilities
- `pack-installation`: 明确"第一方能力 pack 走同一条 install pipeline"，不引入第二路径（delta 只加一条不变量与 scenario，不改既有 requirement 主体）。

## Impact

- 新增：`packs/facet-guide/`（manifest + `skills/use-facet/SKILL.md`）、`packs/tide-guide/`（manifest + `skills/use-tide/SKILL.md`）；可能再来 `packs/steel-verify/`。
- 修改：`facet/cli/facet.js` 的 `connectRun`（在铸键/挂 MCP 后，装第一方能力 pack 到目标 harness 落点，复用 `install` 内核）；`lib/harness-catalog.json` 不改（落点已声明）。
- 复用：`writeSkillSnapshot` / `writeModuleSnapshot` / `writeMcpConfig` / applied-ledger —— 不新造。
- 兼容：`facet connect` 既有行为不变（只是多装第一方能力 pack）；不装则不发生；`facet uninstall` 仍精确还原。
- 风险边界：hooks 不在本 change；受管块不误删是硬不变量（沿用 yongyi/既有 ledger 纪律）。
