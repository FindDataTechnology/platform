# Proposal

## Why

facet 支持 13 个安装目标（claude-code/cursor/zcode/codex/gemini-cli/qwen/opencode/qoder/pi/openclaw/hermes/trae/workbuddy），但 **模型键写入仅 9 个**（Cursor/WorkBuddy/ZCode/Trae 只能装技能/SKILL.md，不写模型键）；每个 harness 配置文件格式、键写入方式、MCP 支持、已知坑完全不同。用户在本地装 pack、配凭据、跑 doctor 时，极易撞到 harness 特有的坑（qwen MCP 审批门、opencode Windows 崩溃、Codex provider 回退、gemini-cli 登录提示）。上百台机器规模下，缺一个统一的**兼容矩阵查看面 + 自动化规避 + doctor 增强**，用户只能靠翻文档、试错、问人。

## What Changes

- **兼容矩阵文档化**：新增 `docs/ecosystem/harness-compat-matrix.md`（完整表格：配置文件、键写入、MCP 支持、已知坑、自检命令）
- **CLI 矩阵查看**：新增 `facet harness matrix [--target]` 打印完整/单个 target 兼容表
- **doctor 增强**：`facet doctor --target <t>` 增加 per-target 兼容检查（配置文件存在性、MCP 生效性、模型键生效性、已知坑提示）
- **坑自动化规避**：qwen 自动写 `tools.approvalMode=auto` + 提示 `qwen mcp approve`；opencode Windows 提示 `opencode serve`；codex 自动写 `model_provider = "facet"` 避免回退
- **pack 兼容声明**：manifest 增加 `harnessCompat` 字段（声明支持/不支持的 target），`facet install` 交叉检查

## Capabilities

### New Capabilities
- `facet-harness-compat-matrix`: facet 多 harness 兼容矩阵的文档化、CLI 查看、doctor 增强、坑自动化规避、pack 兼容声明与交叉检查

### Modified Capabilities

（无——底层哈内斯逻辑不动，只补矩阵面与自动化规避）

## Impact

- `facet/cli/facet.js`：新增 `harness matrix` 子命令；`doctor` 增加 per-target 检查；`writeLlmConfig` 补 qwen/opencode/codex 自动化规避；`facet key provision` 交叉检查
- `docs/ecosystem/harness-compat-matrix.md`：新增完整兼容矩阵文档
- pack manifest schema：增加 `harnessCompat` 字段（可选，声明支持/不支持的 target 列表）
- 技能：facet-harness / facet-install / facet-doctor 补矩阵查看与自动化规避说明