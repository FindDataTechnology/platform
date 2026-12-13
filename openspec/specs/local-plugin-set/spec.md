# local-plugin-set Specification

## Purpose
定义本地插件清单的迁移契约：哪些核心能力应插件化（可装卸且不绑定固定 URL）、`mcp-local` 与 `proxy-local` 的实现形状、`dashboard-local` 被否决的判据——使蓝图 ac-lzd-1 的「本地插件清单」从一句话变成可装卸的三态能力。

## Requirements

### Requirement: mcp-local 插件把本地目录源变成可装卸能力

`packs/mcp-local/` SHALL 为合法 facet 插件包：`facetPlugin.id = "mcp-local"`，`provides.routes ⊆ ["/mcp-local/*"]`，`provides.surfaces: ["mcp-local-catalog"]`；entry SHALL import `facet/mcp-catalog-local.js` 库（MUST NOT 复制投影逻辑）。`facet/index.js` 的目录源 SHALL 经插件宿主从已装 mcp-local 取；未装时目录面 MUST 为空且启动日志明示原因（诚实降级，非静默失败）。

> 实施注记（D4）：surface 字面名为 `mcp-local-catalog` 而非 `mcp-catalog-local`——宿主的
> surface 命名空间规则要求 `<id>` / `<id>-…` / `<id>/…`，与插件 id `mcp-local` 不能同时
> 成立。判定见 design「实施偏差 D4」。

#### Scenario: 装即多一面

- **WHEN** 装载 packs/mcp-local
- **THEN** `GET /mcp-local/catalog` 返回 200 且条目与库直调 `projectLocalCatalog` 逐字段一致

#### Scenario: 卸即 404 且目录面诚实为空

- **WHEN** 卸载该插件后重启 facet
- **THEN** `/mcp-local/*` 404（墓碑语义不变）；目录面为空数组且启动日志含「未装 mcp-local」

### Requirement: proxy-local 是 exec 适配器最小插件

`packs/proxy-local/` SHALL 声明 `facetPlugin.provides.exec: ["local"]` 并在 entry 实现 `registerAdapter(ctx)` 注册一个最小 harness 工厂；装后 `host.harnessNames()` SHALL 含该适配器名，卸后 `create()` MUST 拒答（-32005）。`harnessNames()` 的「卸后不再含」受 kernel 注册表只增限制（见 design D6）：名字留作拒答桩，可观察契约是 `create()` 拒答。

> 实施注记（D5）：`spawn` 是「单机 spawn 形态」的口语说法，宿主的 exec kind 是闭集
> `["local", "k8s"]`；声明 `["local"]`、适配器名 `local`。判定见 design「实施偏差 D5」。

#### Scenario: 装载注册、卸载拒答

- **WHEN** 装 packs/proxy-local 并调 harnessNames
- **THEN** 列表含其适配器名；卸载后再调 `create()` 拒答（-32005，宿主换成拒答工厂）

### Requirement: dashboard 托管不插件化的判定被记录

本 change SHALL 在 design 记录否决判定：`/api/pack-dashboard/` 是 ac-pnd-1 的公开 URL 契约，与插件命名空间规则（路由必须 `/<pluginId>/`）不可同时成立。蓝图 ac-lzd-1 的本地插件清单 MUST 不再含 dashboard-local。

#### Scenario: 判定与蓝图一致

- **WHEN** 跑 `node scripts/check-product-blueprint.mjs --strict`
- **THEN** 退出 0，且 ac-lzd-1 文本不含 dashboard-local
