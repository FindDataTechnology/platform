# audit-ledger-plugin Specification

## Purpose
定义首个真实线上插件 `audit-ledger` 的完整契约：包格式实例（manifest `facetPlugin` 段 + entry 落盘形状）、宿主审计事件订阅注入点、`/audit/events` 行为、以及蓝图 ac-pad-1/2 判据从测试夹具升级为真实对象——使「装即多一面、卸即 404、核心零改动」从夹具断言变成可复跑的验收。

## Requirements

### Requirement: audit-ledger 插件包格式

`packs/audit-ledger/` SHALL 为合法 facet 插件包：manifest 含 `facetPlugin` 段（`id: "audit"`——路由命名空间 `/<facetPlugin.id>/` 是宿主结构判据，pack 名另算 `audit-ledger`；`provides.routes ⊆ ["/audit/*"]`、`contributes: ["service"]`、`requires.core` 为 semver 范围），entry MUST 位于 `PLUGIN_ENTRY_CANDIDATES` 之一并导出 `plugin` 对象。

#### Scenario: 声明校验与装载

- **WHEN** `validateFacetPlugin(manifest.facetPlugin)` 对 `packs/audit-ledger/manifest.json` 运行
- **THEN** 返回空错误集；`plugin list` 输出含 `audit`（packId `audit-ledger`）

#### Scenario: 越界声明被拒

- **WHEN** 把 `provides.routes` 改成 `["/api/packs"]`（核心前缀）
- **THEN** 装载被拒并指名冲突

### Requirement: 宿主审计事件订阅点

`facet/plugin-host.js` SHALL 向已激活插件暴露审计事件订阅（`activate(ctx)` 的 ctx 含 `onAuditEvent(cb)`）；宿主记录任何 `add/remove/enable/disable` 事件后 SHALL 通知全部已订阅插件；插件 disable 后 MUST NOT 继续收到通知。该注入点 MUST NOT 引入宿主身份分支（ac-oct-2 词面判据不受影响）。

#### Scenario: 订阅收事件

- **WHEN** 宿主 `add` 一个已激活的 audit-ledger 插件后又有一次 `disable`
- **THEN** 插件收到两条事件（action 分别为 add / disable），各带 pluginId 与 declarationHash

#### Scenario: disable 后静默

- **WHEN** 插件已 disable，宿主再做一次 add 其他插件
- **THEN** 该插件收不到通知

### Requirement: /audit/events 行为

插件 SHALL 提供 `GET /audit/events` 返回自身落盘 JSONL 的事件数组（`[{at, action, pluginId, declarationHash, operator}]`），`GET /audit/ping` 返回 200 存活探针。事件存储 MUST 位于插件 state dir（宿主编排注入），MUST NOT 写核心树或核心数据库。

#### Scenario: 安装后面可见

- **WHEN** 真宿主装载 packs/audit-ledger
- **THEN** `GET /audit/events` 返回 200 且数组至少含一条 `action: "add"` 的事件

#### Scenario: 卸载后 404

- **WHEN** 宿主 `remove` 该插件
- **THEN** 同路由不再注册（宿主路由表无 `/audit/*`），请求得到 404

### Requirement: ac-pad 判据以真实对象执行

`test/audit-ledger-plugin.test.mjs` SHALL 用真插件目录 + 真 `createPluginHost`（tmpdir pluginRoot）执行蓝图 ac-pad-1/2 全链；验收判据 MUST 包括：装后 200 且有安装事件、卸后 404、核心包 `git status --porcelain` 输出为空。

#### Scenario: 三断言链

- **WHEN** 运行该测试
- **THEN** 三条断言全过；把 `packs/audit-ledger` 目录改名后重跑 → 装载失败、测试红

#### Scenario: 核心零写入

- **WHEN** 装/卸全链完成后在仓根执行 `git status --porcelain`
- **THEN** 输出为空（插件只写自己的 state dir）
