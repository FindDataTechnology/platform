# tide-facet-harness-compat-matrix Specification

## Purpose
facet 多 harness 兼容矩阵 SHALL 显性化、可查、可自检、可自动化规避：完整矩阵文档化、CLI 可查、doctor per-target 自检、已知坑自动化规避、pack 兼容声明交叉检查。

## Requirements

### Requirement: 兼容矩阵文档化与 CLI 查看

新增 `docs/ecosystem/harness-compat-matrix.md` SHALL 完整表格（13 个安装目标、9 个模型键写入目标、配置文件路径、模型键写入方式、MCP 支持、已知坑、自检命令）。
新增 `facet harness matrix [--target <t>]` SHALL 打印完整/单个 target 兼容表（配置文件、键写入、MCP 支持、已知坑、自检命令）。

#### Scenario: 用户想知道 qwen 的兼容情况
- **WHEN** 执行 `facet harness matrix --target qwen`
- **THEN** 显示 qwen 行：配置文件 `~/.qwen/settings.json`、模型键写入 `modelProviders.openai`、MCP 需 `qwen mcp approve` + `tools.approvalMode=auto`、已知坑、自检命令

#### Scenario: 用户想看完整矩阵
- **WHEN** 执行 `facet harness matrix`
- **THEN** 打印 13 个 target 的完整表格（安装目标/模型键写入/配置文件/键写入/MCP/坑）

### Requirement: doctor per-target 兼容自检

`facet doctor --target <t>` SHALL 增加 per-target 检查：
- 配置文件是否存在且可读
- MCP 是否生效（qwen：是否已 approve；opencode：是否能连接）
- 模型键是否生效（配置文件中是否写入 sk-、router 是否可达）
- 已知坑提示（qwen：是否需 `qwen mcp approve`；opencode Windows：是否建议 `opencode serve`；codex：是否已设 `model_provider=facet`）

#### Scenario: 用户在 Windows 跑 opencode
- **WHEN** 执行 `facet doctor --target opencode` 在 Windows 上
- **THEN** 检测到 Windows，提示 `opencode run` 可能崩溃，建议 `opencode serve --port 4096` + API 模式

### Requirement: 已知坑自动化规避

`writeLlmConfig` / `facet key provision` / `facet install` 在写入配置时 SHALL 自动应用规避：
- **qwen**：写入配置时自动设 `tools.approvalMode=auto`；安装完成后提示 `qwen mcp approve <server-name>`
- **opencode**：Windows 下 `facet key provision --target opencode` 打印警告 `opencode run 可能崩溃，建议 opencode serve --port 4096`
- **codex**：`writeLlmConfig` 自动写入 `model_provider = "facet"` 避免回退内置 openai provider
- **gemini-cli**：自动设 `security.auth.selectedType=gemini-api-key` 避免登录提示

#### Scenario: 用户装 qwen pack
- **WHEN** 执行 `facet install qwen-pack`
- **THEN** 配置文件自动写入 `tools.approvalMode=auto`，安装完成后提示 `请执行：qwen mcp approve <server-name>`

### Requirement: pack 兼容声明与交叉检查

pack manifest 新增可选字段 `harnessCompat` SHALL 支持：`{ supported: ["claude-code", "gemini-cli"], unsupported: ["cursor", "workbuddy"] }`（可选，缺省视为全支持）。
`facet install <pack> --target <t>` SHALL 交叉检查：若 target 在 unsupported 列表 → 拒绝安装并报告兼容列表；若不在 supported 且 unsupported 为空 → 警告但允许。

#### Scenario: 用户在 cursor 装不兼容 pack
- **WHEN** pack manifest 声明 `unsupported: ["cursor"]`，用户执行 `facet install my-pack --target cursor`
- **THEN** 拒绝安装，报告「该 pack 声明不支持 cursor，兼容目标：[...]」
