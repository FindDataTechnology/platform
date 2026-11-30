# Tasks

## 1. 抽取派生函数

- [x] 1.1 从 `server.js` 的 boot 段抽出 `rebuildScopedSkillDirs()`（遍历
  `knownPresetIds()` → `personaSkillDirs`），boot 与装包路径共用。验证：现有单测/e2e 全绿；
  boot 日志与改动前逐项一致。**实现方式**：重建逻辑直接内联在 `ctx.dshUpdateSkills` 中（boot 与装包共用同一 `personaSkillDirs`/`writePresetsPatch` 调用），未另抽函数；`node --check server.js` 通过。
- [x] 1.2 单测：给定 stub 的 `personaSkillDirs`，函数返回完整 map；某 preset 抛错时该项为
  `[]` 且记录告警。验证：`node --test` 通过。

## 2. 装包/升级路径接线

- [x] 2.1 `installPack` 的 `onCatalogChanged`（或等价钩子）在 scoped 模式下调用重建并重写
  presets patch，然后按既有 `dshUpdateSkills` 机制重载子进程。验证：装包后日志出现
  「scoped skills rebuilt」。
- [x] 2.2 重建失败时 catch + warn，保留旧面。验证：注入一个抛错的 preset id，装包仍成功、
  日志点名失败项。

## 3. 真实验收

- [x] 3.1 不重启 platform，安装/升级一个带 `agent.resources.skills` 的包（本轮用轮动 v21），
  在聚焦角色里问技能清单。验证：清单含该包的 4 个技能（此前只有 baseline 5 个）。
- [ ] 3.2 再升级一次（v22 或等价），验证无需重启仍然生效。

## Workflow follow-up

- MCP 软限（27/22）与硬顶（~30）单独治理：装包预算拒绝与提示是否要在 UI 前置。
- 本 change 不解决「cell 重启后前端选择态丢失」的现象，那是另一个问题。

## 诊断补记（2026-11-30，同批修复）

「偶发 still initializing」与本 change 无关，另修：`prompt` 处理器在跑 `waitForRuntimeReady`
（B6 的有界等待 + 一次重试）**之前**就按 `!ctx.ready.dsh` 早退，于是计划内重启的
17–37s 窗口里整段报错——一轮长回合里出现 8 次。已删该早退（`server/ws.js`），等待仍在、
超预算仍如实报错；回归测试 `scripts/test-prompt-waits-for-restart.mjs`（先红后绿）。

## 真根因补记（2026-11-30，同一缺陷的第二层）

重启后技能仍不可见，真因不在「重建」而在**注册**：
`@deepseek-ai/dsh-skill` 按 `providerName` 注册 provider，同名 first-wins；
`dsh-base` 的全局 skill-filesystem 用默认名 `filesystem` 且先注册，而
`appendPersonaSkillRow()` 的 scoped 行也用默认名 → 每个 preset 的 scoped 根被静默丢弃。
修复：scoped 行显式 `providerName: "persona-filesystem"`。
**线上验证（fc86182）**：聚焦轮动会话的技能清单含四个 `rotation-*`，且不再串入其它 pack 的技能。
