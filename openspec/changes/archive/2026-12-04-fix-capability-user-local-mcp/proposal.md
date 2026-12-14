# Proposal

## Why

`fix-capability-mcp-unresolved` 让 pack 的 MCP 引用按 registry 索引解析：索引缺席
且不在本地绑定 roster 的引用判为 `server-unavailable`。这条判定有一个未覆盖的
来源：**用户自己安装的本地 MCP**。

它落在用户 cell 的 `extension_configs` 行（extension-store），而市场读面运行在
gateway 进程：按设计 `gateway/index.js` **不持有任何用户数据**，cell 之间相互隔离
（托管 cell 可能在不同的机器上），gateway 读不到另一个 cell 的 SQLite。于是：

- 用户装了 `my-machine-mcp`，pack 引用它 → 索引里没有 → 市场显示「不可用」。
- 实际它可能完全可用。这是把「读不到」当成「不存在」，与仓库反复修的
  「读不到 ≠ 读到零」是同一形态。

市场进程结构上无法枚举每用户本地行，所以不能靠加 roster 修——需要把判定从
「缺席即缺失」改成「缺席 = 未知；只有索引显式停用才是确定缺失」，并在读面
把两种状态分开呈现。

## What Changes

- `lib/capability-layer.js`：`UNRESOLVED_REASON` 新增 `local-unverified`。索引
  缺席或不可达 ⇒ `local-unverified`（未知）；仅索引条目显式 `enabled:false`
  ⇒ `server-unavailable`（确定缺失）。
- `lib/local-binding-servers.js`：注释声明用户本地行不在 roster 内、市场读不到，
  并指向文档，防止后来者误以为 roster 已覆盖。
- `docs/capability-check.md`：文档化「用户本地 MCP 对市场不可见」与判定表。
- pack 详情读面（`web/src/components/packs/CapabilitySection.tsx` +
  `PackDetailPage.tsx` + `packs-api.ts`）：把 `pack.unresolved.mcp` 的两种 reason
  分别显示为「已停用」与「无法确认（可能是本机安装的 MCP）」，五语 locale。
- `scripts/test-capability-layer.mjs`：先证伪（用户本地引用当前被判
  `server-unavailable`），再覆盖缺失/未知/索引不可达三条判据。

## Non-goals

- 不尝试让 gateway 读取 cell 的 `extension_configs`：跨 cell 隔离是既有契约，
  读取别家 SQLite 会破坏它，且托管 cell 可能不在同一台机器。
- 不改 `registryServerIndex()` 的形状（含停用项会改变发布门/安装门的判据）。
