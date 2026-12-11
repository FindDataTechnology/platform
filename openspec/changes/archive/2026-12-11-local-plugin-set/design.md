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

## 实施偏差（2026-12-11，实施岗；已报调度岗，待主理人裁定）

三处 spec 字面与宿主既有契约 / kernel 实现不能同时成立。处理方式统一为「形状服从宿主
契约、语义不变」，逐条记录事实与代价——不静默改写。

### D4 surface 名：`mcp-catalog-local` → `mcp-local-catalog`

- **事实**：`lib/plugin-contribution-spec.js` 的 `validateSurfaces` 要求 surface ∈
  `<id>` / `<id>-…` / `<id>/…`。本插件 id 必须是 `mcp-local`（路由要在 `/mcp-local/*`），
  而 `mcp-catalog-local` 不以 `mcp-local-` 开头 ⇒ `host.install` 直接拒。实测错误原文：
  `facetPlugin.provides.surfaces[0]: surface 'mcp-catalog-local' is outside this plugin's namespace`。
- **选择**：surface 名 = `mcp-local-catalog`（同一语义：本地 MCP 目录面）。核心与插件
  共用 `facet/mcp-catalog-local.js` 的 `LOCAL_CATALOG_SURFACE` 常量，不各写一份字面量。
- **代价**：spec/场景里的字面名字改一次。要保留原字面需改 `validateSurfaces`（本簇
  白名单外，且等于给「surface 越出插件命名空间」开口子）。

### D5 exec kind：`["spawn"]` → `["local"]`

- **事实**：`FACET_EXEC_KINDS = ["local", "k8s"]` 是闭集，`validateExec` 拒未知值；适配器
  **注册名**必须 ∈ `provides.exec`（`plugin-host.js` activate 逐条核对，多注册/漏注册都抛）。
- **选择**：声明 `exec: ["local"]`（= 单机 spawn 形态），适配器名 `local`。`spawn` 是形态
  的口语说法，不是闭集里的值。
- **代价**：spec/tasks 的字面值改一次；要保留 `spawn` 需扩 `FACET_EXEC_KINDS`（白名单外）。

### D6 「卸后 harnessNames 不再含」→ 名字留作拒答桩

- **事实**：`packages/facet-kernel/src/harness.js` 的 `createHarnessRegistry` 只有
  `register`、没有反注册；`plugin-host.js` 的 `deactivate` 因此把同名工厂换成抛
  `unsupportedHarness`（-32005）的桩——**名字仍留在 `names()` 里**。
- **选择**：可观察契约落在 `create()` 拒答（-32005）上；`harnessNames()` 的真实行为由
  测试显式断言（含「名字仍在」这一条），不把内核现状说成插件已摘干净。
- **代价**：字面「不再含」要成立必须给 kernel 注册表加反注册（白名单外，影响所有 exec
  消费者）。

### D7 「经宿主向插件取值」的边界：gate 读声明，取数走共享库

- **事实**：`facet/plugin-host.js` 的运行期表只有 routes/adapters/error，**没有**
  surface provider 的注入点；`activate(ctx)` 只给 `{ pluginId, stateDir, events,
  onAuditEvent }`，不接受任意服务。所以「核心向插件要一个值」在今天没有官方通道。
- **选择**（本簇可实现的最小诚实形态）：核心的 gate 读 `host.list()` 的**声明**
  （enabled + 真有面）决定目录面开/关；条目由核心与插件各自从**同一个库**（同一份
  发布环境）算出来——「条目与库直调逐字段一致」因此是结构性的，不靠约定。
- **未解**：要「插件产出值、核心只消费」，需要宿主加 surface provider（如
  `ctx.provideSurface(name, value)` + `host.surface(name)`）；那要改
  `facet/plugin-host.js`（本簇白名单外）。已作为跨簇提案写入交付报告。

### 未解风险（follow-up，不在本簇）：dist 单文件包里的库解析

- **事实**：`scripts/build-facet-cli.mjs` 把 `facet/index.js` 打成 `dist/facet.js` 单文件，
  `facet/` 下的库不再以独立文件存在；`packs/` 除 guides 外也不随包。
- **影响**：从 npm 产物装 mcp-local 时，entry 找不到 `facet/mcp-catalog-local.js` ⇒ 激活
  失败 ⇒ gate 报 `failed`、目录面为空。这是诚实降级，但不是 ac-lzd-1 想要的「装上有目录」。
- **解除条件**：facet-core-distribution 把该库随包，或宿主提供 surface provider 注入
  （那时插件不需要 import 核心文件）。
