---
stories: []
---

# Proposal: add-mcp-dual-form-endpoints — 双形态 MCP 条目（本地与云端都能用）

## Why（2026-12-16 用户裁决）

「知库和永忆和 tide 一样，云端和本地都要可以用啊」「这应该是一种机制能力，就是本地和
云端都可以用的 pack……云端应该是可以支持指定 url 的，而不只是我们自己的服务，无论
本地私有化还是云端私有化都要支持。」

现状三处断环（取证）：

1. 目录条目的 `configTemplate` 只表达**一种**连接形态；「本地 stdio + 云端 URL」的
   服务（永忆/知库以及后续同类）只能二选一，用户无从选。
2. 两条安装路径（`pack-store.installMcpRef` 与 `POST /api/extensions/mcp`）各自
   处理模板，历史上已因「市场判定」漂移过一次；形态选择与覆盖声明没有归属。
3. `getOwnerEndpoint` 只在 REST 读写路由被调用；`writeMcpPatch` 合成 patch 时
   **从不查覆盖表**——即使用户保存了自己的部署 URL，真实连接仍然指向登记地址。

## What Changes

- `configTemplate` 增三个内嵌字段（18 键物种契约不变，旧条目零变化）：
  `form`（缺省形态）、`localConfigTemplate`（本地形态）、
  `endpointOverridable`（允许把云端形态指向任意 URL——自家云/第三方/私有化）。
- 两条安装路径共用 `registry-bridge.marketInstallConfig`：选形、剥占位头、
  携带 `endpointOverridable` 到已装行。
- `dsh-profile.writeMcpPatchInner` 合成时按 `endpointOverridable` 逐行解析
  `getOwnerEndpoint` 覆盖并替换 url。
- UI 安装表单对双形态条目提供「云端/本地」选择；类型定义同步。
- `fd-memory` 与 `fd-knowledge` 两条目录条目声明双形态（本地入口分别是
  仓内 `mcp/fd-memory-mcp.mjs` → `yongyi serve` 与
  `npx @finddatatechnology/fd-knowledge knowledge mcp`）。

## 判据（负例自证）

- `marketInstallConfig` 纯函数三例：缺省云端形态且携带覆盖声明；`form: local`
  选本地形态、无本地形态时保持云端（负例）；submitted 覆盖云端基底。
- 真实快照两条：`form=cloud` + `endpointOverridable=true` + 云端 url + 本地
  command 四件齐；未声明形态的旧条目投影字节不变（负例）。
- 覆盖到达线路：`test-mcp-endpoints.mjs` 六例（未声明不可覆盖、安全 URL 闸）。
