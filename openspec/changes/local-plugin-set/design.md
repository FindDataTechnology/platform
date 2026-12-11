# Design

## Context

见 proposal.md — Why。事实基线：

- 插件宿主契约（facet-plugin-host，已归档）：pack 带 `facetPlugin` 段 → 宿主装载 entry；路由必须 `/<pluginId>/` 前缀；已验证形态 = audit-ledger（真 pack + 真路由 + 墓碑 + 8 测试）。
- `facet/mcp-catalog-local.js`：本地目录投影（installed pack mcpServers + 快照兜底），当前被 `facet/index.js` 的 initSupplyCatalog 直接消费。
- `facet/pack-dashboard-routes.js`：托管 `GET /api/pack-dashboard/:packId/*`（ac-pnd-1 的判据对象）。
- 蓝图 v11：ac-lzd-1 的本地插件清单 = mcp-local / proxy-local（dashboard-local 已否决并修订）。

## Goals / Non-Goals

**Goals:**
- `packs/mcp-local/`：本地目录源成为可装卸插件（核心仅保留库，不保留数据源切换）
- `packs/proxy-local/`：exec 适配器最小插件（证明 exec 面）
- dashboard 托管不迁的判定与记录

**Non-Goals:**（见 proposal）

## Decisions

### D1 mcp-local 是「库不动、装载逻辑迁出」

**选择**：`facet/mcp-catalog-local.js` 保留为纯库（投影函数不动）；插件 entry `packs/mcp-local/facet-plugin/index.mjs` import 它并提供路由/装载钩子；`facet/index.js` 的 initSupplyCatalog 从「直接调库」改为「经宿主向已装插件取目录源」——未装 = 空目录面（诚实降级，启动日志明示）。

**理由**：audit-ledger 模式（插件 import 核心库，不复制逻辑）；核心薄下来的只是**消费方式**，不是能力实现。备选（复制投影逻辑进插件）被否——两份真源。

### D2 exec 适配器插件声明 `provides.exec`

**选择**：`packs/proxy-local/` 的 facetPlugin 声明 `provides.exec: ["spawn"]`，entry 实现 `registerAdapter(ctx)` 注册一个最小 harness 工厂。

**理由**：facet-plugin-host 的 exec 面（`ADAPTER_CAPABILITIES`）已定义但无真实消费者（原生只有跑测试的夹具）；一个真插件把它接通，同时给 proxy-local 一个非空语义位置（本地关闭代理池的开关）。

### D3 dashboard 托管不迁（判据冲突）

**选择**：不建 dashboard-local。理由：`/api/pack-dashboard/` 是 ac-pnd-1 的判据对象（公开 URL 契约），插件命名空间要求 `/<pluginId>/`——不可同时成立。蓝图 v11 已把该件从清单移除。

**备选**：放宽命名空间规则让插件声明绝对路径——被否（命名空间隔离是防「插件覆盖核心路由」的核心约束，为一个案例开口子 = 长期漏洞）。

## Risks / Trade-offs

| 风险 | 缓解 |
|------|------|
| mcp-local 未装时本地 facet 目录面为空被误读为 bug | 启动日志明示 + `facet plugin list` 显示未装；蓝图 ac-lzd-1 的判据本来就要求「安装本地插件清单」后五步成立 |
| 宿主取目录源的新接口与既有消费方回归 | 既有测试全跑；三态（未装/已装/装载失败）单测 |

## Migration Plan

1. `packs/mcp-local/`（manifest + entry + 测试）。
2. `facet/index.js` 消费方式切换（经宿主取源）。
3. `packs/proxy-local/`（exec 最小件 + 测试）。
4. 蓝图 v11 已修订（本 change 立账时）。
5. 归档。

## Open Questions

- 宿主「向已装插件要目录源」的接口形状（surface 声明 vs 约定的函数导出）——实施时按 facet-plugin-host 的 surfaces 机制优先。
