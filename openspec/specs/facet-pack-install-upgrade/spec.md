# facet-pack-install-upgrade Specification

## Purpose
pack 安装升级 SHALL 有冲突检测、三向合并升级、权限 CLI、依赖可视化——把「装包即用」的隐性假设显性化、可操作化。

## Requirements

### Requirement: 冲突检测与三策略

`facet install <pack> [--force|--skip-conflicts|--rename-conflicts]` SHALL 安装前扫描目标 harness 技能目录，检测同名技能/人设/MCP 引用冲突：
- 默认：有冲突拒绝安装，报告冲突清单（类型、名称、来源 pack、本地路径）
- `--force`：强制覆盖本地文件
- `--skip-conflicts`：跳过冲突项，仅安装无冲突部分
- `--rename-conflicts`：冲突项自动重命名（加 pack 前缀，如 `my-skill` → `packname-my-skill`）

#### Scenario: 两个 pack 同名技能
- **WHEN** 先装 pack A（含技能 `foo`），再装 pack B（也含技能 `foo`）
- **THEN** 默认拒绝并报告「技能 foo 冲突：A 已装在 ~/.claude/skills/foo，B 也要装」；`--rename-conflicts` 后 B 的装为 `packB-foo`

### Requirement: 升级三向合并

`facet update <pack> [--dry-run]` SHALL 执行三向合并（base=旧 pack 版本文件、theirs=新 pack 版本文件、ours=本地改动文件）：
- 无冲突：自动合并
- 冲突：交互式解决或生成 `.rej` 文件供人工处理
- `--dry-run`：只显示 diff 与冲突预估，不写盘

#### Scenario: 本地给 pack 打补丁后升级
- **WHEN** 本地改了 pack A 的技能 `foo`，随后 `facet update A`
- **THEN** 三向合并保留本地改动，仅合并上游新增/修复；冲突生成 `.rej` 不静默覆盖

### Requirement: 权限 CLI 化

`facet permission` 子命令组 SHALL 提供：
- `check <pack>`：列出该 pack 需要的所有权限（group/scope/metering）及当前满足情况（✓/✗ + 过期时间）
- `grant <pack> <scope>`：为当前用户/组授予权限（写注册表）
- `revoke <pack> <scope>`：撤销权限
- `list`：列出当前用户/组拥有的所有权限及过期时间

#### Scenario: 用户装了 pack 却调不了工具
- **WHEN** 执行 `facet permission check my-pack`
- **THEN** 输出「metering:pro 必需 ✗（未授权）、group:team-a 必需 ✓（2026-12-31 过期）」；`facet permission grant my-pack metering:pro` 后复查变 ✓

### Requirement: pack 依赖可视化

`facet pack deps <pack>` SHALL 打印依赖树（技能依赖、MCP 引用、人设依赖），格式：
```
my-pack
├── skills: foo, bar
├── mcp: github, slack
└── persona: analyst
```

#### Scenario: 排查冲突根因
- **WHEN** 执行 `facet pack deps conflicting-pack`
- **THEN** 看到其依赖的技能/MCP/人设，快速定位冲突来源
