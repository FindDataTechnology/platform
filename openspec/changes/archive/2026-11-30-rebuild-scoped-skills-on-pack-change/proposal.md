# Proposal: rebuild-scoped-skills-on-pack-change

## Why

`PERSONA_SCOPED_SKILLS=1` 的部署里，每个 preset 的技能根目录表（`skillDirsByPreset`）只在
**进程启动**时构建一次（`server.js` 的 boot 段）。装/升级一个包时：

- `pack-store.installPack` 把技能物化到 `custom-skills/packs/<id>/`（实测 4 个技能都在）；
- DB `installed_packs.version` 也更新了（实测 v21）；
- 但 presets patch 里的 scoped skill 行仍是旧表 → 聚焦角色的 `customSkillDirs` 只有
  `/app/skills`，**包技能对模型不可见**。

2026-11-30 实测：装 v21（给 agent 声明了 skills/mcpServers）后，同一条只问「你有哪些技能」
的会话只列出 baseline 5 个；重启整个 platform pod 后表才重建。也就是说，装包/升级在
scoped 模式下需要一次**全进程重启**才生效——这是一条用户不可见、也没有任何提示的断链。

## What Changes

- **装/升级后重建 scoped skills 表**：`installPack` 的 `onCatalogChanged` 路径除了重启
  runtime，还要重新计算 `skillDirsByPreset` 并重写 presets patch（与 boot 同一函数），
  然后按既有 `dshUpdateSkills` 机制让子进程拿到新面。
- **副作用可见**：重建失败不得静默——至少 warn 并保留旧表（继续 baseline-only 要出现在
  诊断里，而不是让模型"看不见技能"成为谜）。
- **升级路径同样适用**（不只是首次安装），因为 agent resources 可能在任意版本才补上。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `pack-agent-scoping`: 新增「装包/升级改变资源声明后，聚焦面的技能与工具范围 SHALL 在不
  重启进程的前提下重新派生」。boot-only 派生视为不满足。

## Impact

- 代码：`server/routes/packs.js`（onCatalogChanged/onInstalled 钩子）、`dsh-profile.js`
  暴露一个可复用的 `rebuildScopedSkillDirs()`、`server.js` 复用同一函数。
- 不涉及：不改 pack 内容、不改 dsh 契约、不改 MCP 预算策略（28/22 的软限单独治理）。
- 验收：装一个改过 agent resources 的包，不重启 platform，聚焦角色问技能清单应含包技能；
  再升级一次仍成立。
