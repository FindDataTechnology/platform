# Proposal

## Why

facet CLI 与 tide CLI 对「人和 AI 用」都还没有收口，2026-12-09 实测：

- **装完的 pack，facet 自己读不到也跑不了**。`install` 只把 skills/commands/rules/subagents 写进各 harness 目录；`~/.facet/installed.json` 只记 `packId/name/version/target`，**不存 manifest**——装了什么命令、什么岗位、什么 MCP，本地离线无从得知。pack 声明的 `commands` 模块（`{name,description,prompt}`）只写进 harness 的命令目录，facet 自己从不执行；要跑只能靠那个 harness 的斜杠命令，无 harness/跨 harness 时没有统一入口。全仓 0 个 pack 在用 `commands`——机制先于语义，现在把语义定对的窗口。
- **install 不可脚本化**。`--target`/`--write-mcp` 已有，但 install **没有任何 `--json`**（输出是人读 prose）；AI/CI 只能解析自然语言或包一个 skill 教它跑。
- **help 是 215KB 单文件里一块手写 USAGE**。19 个命令的 usage 行与长文案混排，没有 `facet <cmd> --help`，没有机器可读形态；新增/改命令要人肉同步这坨文本。
- **tide 命令行不完整**：`scripts/tide.mjs` 无 bin、未发布；无参 `tide` 已退 0（勿动），但 `tide help`/`--help` 子命令仍落 default 分支 **exit 2**；读命令无 `--json`；其 facet 依赖是两处硬编码（`tide.mjs:120` 与 `tide-run-backlog.mjs:219` 的 `facet/cli/facet.js … --harness acp`），换机器必挂，用户已确认"tide 现在必须基于 facet 跑，希望可配置"。

## What Changes

- **`facet install --json`**：安装产出一行结构化 JSON（`packId/version/target/written[]/skipped[]/mcp[]`），prose 保留为默认。非 TTY 已拒绝猜 target（保留）；`--write-mcp` 已免交互（保留）。
- **装了就能读、就能跑（核心）**：
  - `install` 在 `installed.json` 行内落 `manifest`（一个字段，不新增状态文件），装完离线可查；
  - `facet packs [--json]`：读 install 台账，列每个已装 pack 的岗位/命令/MCP 与命令总览（离线）；
  - `facet packs <packId> [--json]`：单包详情；
  - `facet cmd <packRef> <command> [--prompt "…"] [--json]`：解析已装 pack（台账 manifest 优先，离线；未装则喂市场 id），用 `chat --pack` 同一执行底座（`createSession` + persona/skills 物化）跑该命令的 prompt。这就是「pack 的命令通过 facet 跑」。
- **help 单一真源**：CLI 内建 `COMMANDS` 元数据表（name/summary/usage/flags/subcommands/exitCodes），人读 USAGE 由表渲染（既有长文案保留为尾部 GLOBAL_NOTES，内容不动）；`facet help --json` 输出结构化命令目录；`facet <cmd> --help` 给单命令详情。
- **tide CLI 对齐**：修 `tide help` exit 2；`tide status/list --json`；`tide dispatch` 的 facet 调用可配置（`FACET_BIN` 环境变量 + `--harness`/`--model` 透传），伪 `--runner acp` 保留。不新造 runner。

## Capabilities

### New Capabilities

- `facet-pack-command-surface`: 「装完的 pack 在 facet 侧可读、可执行」——install 台账携带 manifest、离线列已装 pack 与其命令、`facet cmd` 用既有本地会话底座执行 pack 声明的命令且如实报告执行路径。
- `facet-cli-catalog-contract`: facet CLI 的命令目录是单一真源——人读 USAGE 与 `--json` 目录同源派生，`<cmd> --help` 逐命令，机器读的 `help --json` 稳定可解析；install 提供 `--json` 供 AI/CI 消费。
- `tide-cli-surface`: tide 命令行的可用面——`help` 不为错误、读命令有 `--json`、派发经 facet 的调用点可配置（二进制路径/harness/model），不硬编码仓内路径。

### Modified Capabilities

- `facet-editor-cli`: install 输出增加 `--json` 机器可读形态（既有 prose 行为保留）；install 台账行携带 manifest 供后续读/跑；其余安装语义不变。

## Impact

- **代码**：`facet/cli/facet.js`（install `--json`、packs/cmd 子命令、COMMANDS 表与 help 渲染、installed.json 行加 manifest）；`scripts/tide.mjs`（help/`--json`）；`scripts/tide-run-backlog.mjs`（`FACET_BIN`/`--harness`/`--model` 透传）；`facet/cli/package.json`（如加 bin 别名）。
- **数据**：`~/.facet/installed.json` 行新增 `manifest` 字段（向后兼容——旧行无此字段时 `facet packs` 回落市场/本地再取，如实标注 offline=false）。
- **依赖**：无新增；执行底座复用 `packages/facet-kernel` 的 `createSession` 与 `facet chat --pack` 的物化路径。
- **风险**：① installed.json 写入大对象（manifest 约几 KB/包，可接受；旧行兼容必须显式处理）；② `facet cmd` 的命令 prompt 可能声明需要某 MCP 工具而该工具未连接——须如实报「命令已跑、MCP X 未连接」而非静默；③ help 表与既有 19 命令的 usage 文案要保持逐字一致（表是渲染源，不能漂）；④ tide 的 `--runner facet` 行为不能变（只把硬编码换成可配置）。
