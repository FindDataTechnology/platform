# Proposal

## Why

工具描述增强（`tool-description-enrichment`）上产时判据是「有注释的工具模型面获增强」，
但**没有一条判据问「增强是否真的到达了任何一个 cell」**。2026-11-24 生产实测：39 个 cell、
347 个已拼装服务位，**送达的 brief 为 0 条**——而 `supply-annotations` 里有 644 条五语策展
注释，文件就躺在镜像里。

三层缺陷各自独立，任一层单独存在，结果都是 0：

1. **注释文件从不加载。** `loadRepoAnnotations()` 只在 legacy `doRefresh()` 里调用。生产早已
   切到 facet 通道（`FACET_CATALOG_URL`），而离线默认（无任何目录源）同样不经过 `doRefresh`
   ——两种部署形态都是「644 条在盘、0 条进目录」。谦面侧 `facet/index.js` 是模块作用域调用
   的，所以同一个文件在两个进程里行为不同，这个差异没人写过。
2. **只有旧通道合并该文件。** 仅 legacy `mapServer` 把仓库注释并进条目；facet 投影与随包的
   离线快照都不合并。于是走 facet 通道时注释连**目录层**都到不了，更谈不上工具面。
3. **overlay 的键与运行时注册名不是同一个名字。** overlay 以 registry 条目名
   （`facet-market-mcp`）为键，而 dsh 注册的是 `mcp__<serverName>__<leaf>`，其中 `serverName`
   来自 `mcp.json`/DB 的拼装名（`facet-market`）。生产实测：25 键的 overlay 对 12 个已拼装
   服务，命中 0。

附带两个同源问题：首次 `writeMcpPatch` 早于 `initRegistryBridge`（首次拼装必然空且不会重跑）；
随包 `market-annotations.json` 作为派生件曾静默落后真源 60 条注释 / 3 个服务器。

## What Changes

- **注释源在 `initRegistryBridge` 里加载**（facet/legacy/离线三条通道都经过它），并保留
  `doRefresh` 的每轮重载（mtime 缓存，幂等）。
- **`mergedMarketCatalog` 对每个非桥接物种合并仓库注释**，优先级与 `mapServer` 一致
  （registry 元数据胜出，缺失字段由策展条目回填）。
- **新增 `ANNOTATION_NAME_ALIASES` + `alignBriefsToComposedNames()`**：写 overlay 前把目录键
  重映射到本次拼装实际会注册的名字。别名对由**工具名身份**证明，不由 URL 或 credentialRef
  推断（两者都不 1:1 对应）。别名只在本地名确实被拼装时生效，不产生死条目。
- **`initRegistryBridge` 前移到首次 `writeMcpPatch` 之前。**
- **随包 `market-annotations.json` 按导出器的逐字节格式重新生成**，并加对账闸：真源若在仓库
  旁边，条目集合与注释总数必须一致（`fd-zhesi-reference` 因超出两边校验器的长度上限被排除，
  列入白名单并注明原因）。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `tool-description-enrichment`: 增强的送达成为要求——overlay 必须以运行时注册名寻址，
  且注释源在每条目录通道上都被加载并合并；「有注释」不再等于「已送达」。
- `supply-annotation-overlay`: 仓库注释源（`market-annotations.json`）的加载时机与合并范围
  成为要求，而非某一条通道的实现细节。

## Impact

- **受影响代码**：`registry-bridge.js`、`extension-store.js`、`dsh-profile.js`、`server.js`。
- **不受影响**：工具名、参数 schema、闭包闸输入、`publicFacing` 跳过增强的防线、
  开关关闭时的逐字节行为（均无改动，新逻辑只在有注释且名字命中时添加条目）。
- **数据**：随包 `market-annotations.json` 从 584 条升到 638 条（644 减去被两边校验器拒绝的
  `fd-zhesi-reference` 6 条），条目从 23 增到 25。
- **运维**：无新配置项、无迁移、无 schema 变更。滚动重启后 overlay 在首次 `writeMcpPatch`
  即生成正确内容。