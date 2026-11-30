# Design

## Context

- `server.js` 启动段：`skillDirsByPreset = {pid: await personaSkillDirs(pid)}` → 交给
  `writePresetsPatch`；之后不再重算。
- `pack-store.installPack` → `onCatalogChanged` → `ctx.syncCatalogAgentPresets()` 只重写
  catalog agent presets（技能目录表不在其内）。
- 因此装包后必须重启进程才能把新包技能纳入 scoped 面。

## Goals / Non-Goals

**Goals:**

- 装/升级后重建 `skillDirsByPreset` 并重写 presets patch，子进程按既有机制取新面。
- 失败可见且不破坏旧面。

**Non-Goals:**

- 不改 dsh 的 preset 契约。
- 不处理「27/22 MCP 软限」的治理（另开）。

## Decisions

### D1：把 boot 的派生抽成一个函数，装包路径复用

抽 `rebuildScopedSkillDirs()`（内部就是遍历 `knownPresetIds()` 调 `personaSkillDirs`），
boot 与 `onCatalogChanged` 都调用它。两处各写一份必然漂。

### D2：重建后走 `dshUpdateSkills` 而不是整机重启

现有 `ctx.dshUpdateSkills` 已经能在不重启进程的情况下重建 skills patch 并触发子进程重载；
装包路径已经有 `dshUpdateMcp` 的同类调用，按同一顺序（先技能、后 MCP 或反之，以实际
重载语义为准）执行。

### D3：失败保留旧面并告警

旧面可用比空面好；但要在日志与诊断里留下「本次重建失败、当前仍是旧面」。

## Risks / Trade-offs

- [personaSkillDirs 是 async 且要读 DB/catalog] → 装包钩子已是 async；沿用同一 await 链。
- [并发装包] → 复用现有 `runExclusiveRuntimeMutation` 串行化，避免两个重建互相覆盖。
- [子进程重载成本 ~17s] → 已在装包路径存在（catalog preset 重启），本 change 不新增一类
  等待，只是让技能面与之一致。

## Migration Plan

1. 抽函数，boot 改调用它；行为应逐字节不变（先跑现有测试）。
2. onCatalogChanged 增加重建调用 + 失败告警。
3. 验收：不重启进程装 v21，聚焦角色技能清单应含 rotation-*。
4. 回滚：删掉钩子调用即回到 boot-only。
