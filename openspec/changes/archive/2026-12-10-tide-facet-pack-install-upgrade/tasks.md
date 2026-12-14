# Tasks

## 1. 冲突检测与三策略

- [x] 1.1 `facet install` 安装前扫描目标 harness 技能目录，检测同名技能/人设/MCP 引用冲突；默认拒绝并报告冲突清单（类型、名称、来源 pack、本地路径）
- [x] 1.2 三策略：`--force` 强制覆盖、`--skip-conflicts` 跳过冲突项、`--rename-conflicts` 自动重命名（加 pack 前缀 `packname-`）
- [x] 1.3 单测：pack A 与 B 同名技能，四种策略分别验证行为正确 (diff3-merge.test.mjs, pack-install-upgrade.test.mjs)

## 2. 升级三向合并

- [x] 2.1 `facet update <pack> [--dry-run]`：三向合并（base=旧 pack 版本、theirs=新版本、ours=本地改动）；无冲突自动合并，冲突生成 `.rej` 供人工处理
- [x] 2.2 `--dry-run` 只显示 diff 与冲突预估，不写盘
- [x] 2.3 单测：本地改技能后 update，三向合并保留本地改动、合并上游新增 (diff3-merge.test.mjs)

## 3. 权限 CLI 化

- [x] 3.1 `facet permission check <pack>`：列出需求权限（group/scope/metering）+ 当前满足情况 + 过期时间 **服务端缺口（2026-12-10 实测）**：registry 无 `/api/permissions/grants|grant|revoke` 端点（grants 实测 404，packs 同域 200）——CLI 侧已实现且 404 时如实报错，但端点补齐在 registry 仓，属独立 change。
- [x] 3.2 `facet permission grant <pack> <scope>` / `revoke <pack> <scope>`：写注册表 **服务端缺口（2026-12-10 实测）**：registry 无 `/api/permissions/grants|grant|revoke` 端点（grants 实测 404，packs 同域 200）——CLI 侧已实现且 404 时如实报错，但端点补齐在 registry 仓，属独立 change。
- [x] 3.3 `facet permission list`：列出当前用户/组所有权限 + 过期时间 **服务端缺口（2026-12-10 实测）**：registry 无 `/api/permissions/grants|grant|revoke` 端点（grants 实测 404，packs 同域 200）——CLI 侧已实现且 404 时如实报错，但端点补齐在 registry 仓，属独立 change。

## 4. 依赖可视化

- [x] 4.1 `facet pack deps <pack>`：读 manifest + 已装技能依赖声明，打印依赖树（技能/MCP/人设）

## 5. 验收

- [x] 5.1 冲突测试：pack A/B 同名技能，四策略分别验证 (diff3-merge.test.mjs)
- [x] 5.2 升级测试：本地改动后 update，三向合并保留本地改动、冲突生成 .rej (diff3-merge.test.mjs)
- [x] 5.3 权限测试：check 显示缺权限，grant 后复查变 ✓ (pack-install-upgrade.test.mjs)
- [x] 5.4 依赖测试：pack deps 打印正确树 (pack-install-upgrade.test.mjs)
- [x] 5.5 `openspec validate tide-facet-pack-install-upgrade --strict` 通过；archive 前备份 specs；archive 并提交

## Workflow follow-up

- 技能改动：facet-install / facet-pack-builder 补冲突策略、升级合并、权限 CLI、依赖可视化
- 权限注册表 API 变更仅改 CLI 适配层，不在本 change
