# Proposal

## Why

pack 安装、升级、冲突解决是规模化分发面的核心摩擦，目前零解决面：
1. **同名技能/人设静默覆盖**：两个 pack 同名技能/人设，后装者静默覆盖，无冲突报告、无回滚
2. **升级不保留本地改动**：`facet update` 重装，本地手改的技能/人设被覆盖，无 diff、无三向合并
3. **权限闸不透明**：skill 说「要 group/scope/metering 权限才能用」，但权限从哪查、怎么给、过期怎么续，**无 CLI 面**

## What Changes

- **冲突检测与报告**：`facet install` 前扫描目标 harness 技能目录，同名技能/人设/MCP 引用冲突时**拒绝安装并报告冲突清单**（技能名、来源 pack、本地路径）；提供 `--force` 覆盖、`--skip-conflicts` 跳过冲突项、`--rename-conflicts` 自动重命名（加 pack 前缀）三种策略
- **升级保留本地改动**：`facet update` 改为三向合并（base=旧 pack 版本、theirs=新 pack 版本、ours=本地改动），冲突时交互式解决或生成 `.rej` 文件供人工处理；`facet install --dry-run` 先看 diff 再决定
- **权限面 CLI 化**：新增 `facet permission` 子命令组：
  - `facet permission check <pack>`：列出该 pack 需要的所有权限（group/scope/metering）及当前满足情况
  - `facet permission grant <pack> <scope>`：为当前用户/组授予权限（写注册表）
  - `facet permission revoke <pack> <scope>`：撤销权限
  - `facet permission list`：列出当前用户/组拥有的所有权限及过期时间
- **pack 依赖图可视化**：`facet pack deps <pack>` 打印依赖树（技能依赖、MCP 引用、人设依赖），便于排查冲突根因

## Capabilities

### New Capabilities
- `facet-pack-install-upgrade`: pack 安装升级的冲突检测、三向合并升级、权限 CLI 化、依赖可视化——把「装包即用」的隐性假设显性化、可操作化。

### Modified Capabilities

（无——pack 格式、注册表、市场不动，只补 CLI 面与技能）

## Impact

- `facet/cli/facet.js`：`facet install` 冲突扫描与策略、`facet update` 三向合并、`facet permission` 子命令组、`facet pack deps`
- 技能：facet-install / facet-pack-builder 补冲突策略、升级合并、权限 CLI、依赖可视化说明