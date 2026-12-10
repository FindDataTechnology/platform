# Tasks

## 1. 矩阵数据源与 CLI 查看

- [ ] 1.1 新增 `lib/harness-compat.mjs`：导出完整矩阵对象（13 个 target，含配置文件、键写入、MCP 支持、已知坑、自检命令、是否写模型键）
- [ ] 1.2 `facet/cli/facet.js` 新增 `harness matrix [--target <t>]` 子命令：读矩阵数据打印完整/单 target 表（配置文件、键写入、MCP 支持、已知坑、自检命令、是否写模型键）
- [ ] 1.3 单测：`--target qwen` 显示 qwen 专用行（MCP 审批门、approvalMode、坑）；无参数打印完整表

## 2. doctor per-target 兼容自检

- [ ] 2.1 `facet doctor --target <t>` 增加 per-target 检查：配置文件存在性、MCP 生效性（qwen approve 状态、opencode 连通性）、模型键生效性（配置文件 sk- 写入、router 可达）、已知坑提示
- [ ] 2.2 qwen：检测 `tools.approvalMode`、MCP approve 状态、给出 `qwen mcp approve` 提示
- [ ] 2.3 opencode：Windows 下提示 `opencode run` 崩溃风险、建议 `opencode serve`
- [ ] 2.4 codex：检测 `model_provider=facet`，缺失提示
- [ ] 2.5 gemini-cli：检测 `security.auth.selectedType=gemini-api-key`

## 3. 已知坑自动化规避（写入配置时自动应用）

- [ ] 3.1 qwen：`writeLlmConfig` 自动设 `tools.approvalMode=auto`；安装完成后提示 `qwen mcp approve <server-name>`
- [ ] 3.2 opencode：Windows 下 `facet key provision --target opencode` 打印警告 `opencode run 可能崩溃，建议 opencode serve --port 4096`
- [ ] 3.3 codex：`writeLlmConfig` 自动写入 `model_provider = "facet"` 避免回退
- [ ] 3.4 gemini-cli：`writeLlmConfig` 自动设 `security.auth.selectedType=gemini-api-key`

## 4. pack 兼容声明与交叉检查

- [ ] 4.1 pack manifest schema 增加可选 `harnessCompat`：`{ supported: [], unsupported: [] }`（可选，缺省全支持）
- [ ] 4.2 `facet install` 安装前交叉检查：target 在 unsupported → 拒绝并报兼容列表；不在 supported 且 unsupported 为空 → 警告但允许
- [ ] 4.3 技能：facet-install / facet-harness 补兼容声明说明

## 5. 文档生成与 CI 校验

- [ ] 5.1 新增 `scripts/generate-harness-matrix-doc.mjs`：读 `lib/harness-compat.mjs` 生成 `docs/ecosystem/harness-compat-matrix.md`
- [ ] 5.2 CI 校验：文档与 `lib/harness-compat.mjs` 数据一致

## 6. 验收（真跑）

- [ ] 6.1 `facet harness matrix` 打印完整表；`--target qwen` 显示 qwen 专用行（含 MCP 审批门、approvalMode、坑）
- [ ] 6.2 `facet doctor --target qwen` 检测配置文件、MCP approve 状态、模型键生效、给出 `qwen mcp approve` 提示
- [ ] 6.3 `facet doctor --target opencode` Windows 下提示 `opencode run` 崩溃风险、建议 `opencode serve`
- [ ] 6.4 `facet install qwen-pack` 自动写 `tools.approvalMode=auto`、提示 `qwen mcp approve`
- [ ] 6.5 pack manifest 加 `harnessCompat` 后，`facet install --target cursor` 装不兼容 pack 报错并给兼容列表
- [ ] 6.6 `openspec validate tide-facet-harness-compat-matrix --strict` 通过；archive 前备份 specs；archive 并提交

## Workflow follow-up

- 矩阵数据源 `lib/harness-compat.mjs` 进公开包闭包检查
- 文档生成脚本进 CI，防止代码与文档漂移