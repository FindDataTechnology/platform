# Design

## Context

13 个安装目标、9 个模型键写入目标、配置文件/键写入/MCP/坑全不一样（代码取证：`writeLlmConfig` 9 个分支、install 13 个 target、doctor 只做通用检查）。用户在本地极易撞坑：qwen MCP 审批门、opencode Windows 崩溃、Codex provider 回退、gemini-cli 登录提示。无统一矩阵查看面、无 doctor per-target 自检、无自动化规避、pack 无兼容声明。

## Goals / Non-Goals

**Goals**
- 完整矩阵文档化 + CLI 可查
- doctor per-target 自检（配置文件、MCP、模型键、坑提示）
- 已知坑自动化规避（qwen/opencode/codex/gemini-cli）
- pack 兼容声明 + install 交叉检查

**Non-Goals**
- 不改哈内斯底层逻辑
- 不新增 harness（只补现有 13 个的矩阵）
- 不改 pack 格式核心（只加可选 `harnessCompat` 字段）

## Decisions

**D1：矩阵数据单一来源。** `lib/harness-compat.mjs` 导出完整矩阵对象（配置文件、键写入、MCP、坑、自检命令），供 `facet harness matrix`、`doctor`、`writeLlmConfig` 复用，单一来源防漂移。

**D2：自动化规避写在 `writeLlmConfig`。** qwen `tools.approvalMode=auto`、codex `model_provider=facet`、gemini-cli `security.auth.selectedType=gemini-api-key`、opencode Windows 警告 —— 都在 `writeLlmConfig`/`facet key provision` 里自动应用，用户无感。

**D3：pack 兼容声明可选 + 向后兼容。** manifest 可选 `harnessCompat`，缺省视为全支持；`facet install` 只在声明了 unsupported 且 target 匹配时拒绝，否则警告通过。

**D4：doctor per-target 复用矩阵数据。** `doctor --target` 读矩阵数据做 per-target 检查：配置文件存在性、MCP 生效性、模型键生效性、坑提示。

**D4：文档生成脚本。** `scripts/generate-harness-matrix-doc.mjs` 读矩阵数据生成 `docs/ecosystem/harness-compat-matrix.md`，CI 校验文档与代码一致。

## Risks / Trade-offs

- [矩阵数据与代码漂移] → 单一来源 `lib/harness-compat.mjs` + CI 校验文档一致性
- [pack manifest 新字段破坏旧版] → 可选字段，缺省全支持，旧 pack 不受影响
- [自动化规避可能被用户覆盖] → `writeLlmConfig` 只设默认值（`||=`），用户显式配置优先

## Migration Plan

1. 新增 `lib/harness-compat.mjs` 矩阵数据源
2. `facet/cli/facet.js`：新增 `harness matrix` 子命令；`doctor` 增加 per-target 检查；`writeLlmConfig` 补自动化规避
2. pack manifest schema 加 `harnessCompat` 可选字段；`facet install` 交叉检查
3. `docs/ecosystem/harness-compat-matrix.md` 生成脚本 + CI 校验
4. 技能：facet-harness / facet-install / facet-doctor 补矩阵查看与自动化规避说明
5. 收口：validate → archive

## Open Questions

无。