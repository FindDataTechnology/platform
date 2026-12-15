story: none
story_exempt_reason: "一次性事故修复：恢复既有故事 us-ym-admin-surface / us-zk-admin-surface 的可达性判据——面板入口在托管部署不可达是接线缺陷，不是产品变更。"
---

# Proposal: fix-config-auth-refresh — 登录后不重取 /api/config，memory 面板在托管部署不可达

## Why（2026-12-16 00:4x 实测链）

1. **gateway 的匿名 /api/config 无 memoryEnabled**（gateway/index.js:313 起的匿名分支）。
   `memoryEnabled` 被 `test/config-double-entry-parity.test.mjs` 归为 CELL_ONLY
   （理由「memory 面在认证后的 Sidebar 才读」）。
2. **但 web 只在两个时机取 config**：boot（main.tsx 一次）与 `catalogVersion` 变化
   （App.tsx:259-263）。`identityKey`（登录/换身份）的 effect **只清 listCache、
   不重取 config**（App.tsx:249-253）。
3. 结果：托管部署匿名 boot 拿到的 config 没有 memoryEnabled → 登录后也不重取 →
   `packSurfaceAccess(memoryDeclared, config.memoryEnabled)` 在无 pack 声明 memory
   时永远 false → **记忆页不可达**（knowledge 不受影响：documentsEnabled 在 gateway
   匿名版里有）。

## What Changes

1. `identityKey` effect 加 `void refreshAppConfig()`（与 catalog_changed effect 同形；
   注释本是「identity switch invalidates everything cached for the previous one」——
   config 也是缓存之一）。
2. `test/config-double-entry-parity.test.mjs` 的 CELL_ONLY 条目 `memoryEnabled`
   改注理由：它只在认证后读，但 web 必须在身份变化时重取才能读到——测试加一条
   负例注释指向本 change。
3. **不做**：不在 gateway 匿名版加 memoryEnabled（那会把部署能力暴露给未登录者，
   且 parity 测试的分类逻辑是对的，错的是 web 不重取）。

## 判据（负例自证）

1. 单测（web 侧纯逻辑可测面）：`scripts/test-app-config-refresh.mjs` 扩例——
   identityKey 变化后 app-config-store 的 fetch 被再次调用（mock fetch 计数 ≥2）。
   负例：不改 effect 时该计数为 1（红）。
2. 真部署：登录 platform.finddatatech.cloud 后 `/api/config` 实际返回含
   `memoryEnabled: true`（在 pod 内 curl 带认证头验证），且 web 的 /memory 可达。
