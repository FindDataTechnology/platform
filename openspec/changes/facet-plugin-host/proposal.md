---
stories:
  - us-local-zero-dependency
  - us-one-core-two-hosts
  - us-plugin-add-only-diff
---

# Proposal

## Stories

- `us-local-zero-dependency`
- `us-one-core-two-hosts`
- `us-plugin-add-only-diff`


## Why

ADR-0007（`docs/adr/0007-single-core-plugin-set.md`）裁定：本地与线上是同一份核心 + 不同插件清单。但今天**没有插件宿主**——差异只能靠运行期分叉表达，这正是过去错误架构的形态。本 change 落机制骨架，使「线上新增能力 = 新增插件」在结构上成立。

事实基线：
- `lib/plugin-contribution-spec.js` 已定义贡献类（`skill/ui/service` 允许、`tool` 禁止及其理由）——插件声明的校验先例在；
- `pack` 已是插件级分发单位（pack-store 安装 + `pack-native-dashboards` 的资产托管）——插件即 pack 的自然延伸；
- 供给域 catalog 已有 `plugin` 物种（`SUPPLY_SPECIES`）但无宿主消费它；
- facet 的 14 组路由全部写死在 `facet/index.js` 的启动序列里——**没有任何路由是可装卸的**。

## What Changes

- **插件包格式**：pack manifest 扩展 `facetPlugin` 段——`{ provides: {routes?: [...], surfaces?: [...], exec?: "local"|"k8s"|..., contributes: ["skill"|"ui"|"service"]}, requires?: {core: ">=x"} }`；复用 `plugin-contribution-spec` 的校验骨架并扩展（`tool` 仍禁）。
- **插件宿主**：facet-core 启动序列改为「核心路由 + 按已装插件装载路由组」；提供 `facet-core plugin add|remove|list|enable|disable` 命令与对应读面（已装清单 = 已落盘 pack 的 facetPlugin 声明 + 启停状态）。
- **执行适配器即插件**：`exec: "local"`（spawn）与 `exec: "k8s"` 适配器各自是插件，挂在 facet-kernel 的 harness 路由上；核心只持接口。
- **禁用规则**：插件不得声明 `tool` 贡献（沿用既有理由）；插件不得替换核心内置路由（namespace 隔离：插件路由统一挂 `/<pluginId>/` 前缀）；核心不得读取插件的私有存储（经宿主注入的接口）。
- **白名单闸**：插件装载需过声明校验（贡献类 + 前缀 + 体积上限 + 哈希审计）；装/卸/启停全部事件落台账（可审计）。
- **验收 dogfood**：tide dashboard（`pack-native-dashboards` 的首个实例）作为**第一个插件**装载——它今天已在 pack 里带 dashboard 资产，本 change 把它从「pack 的一个段」提升为「一个插件」的参考实现。

## Capabilities

### New Capabilities

- `facet-plugin-host`: 插件包格式（`facetPlugin` 段与校验）、宿主装载/启停/列表、路由命名空间隔离、执行适配器插件化、装/卸/启停审计——使「同一核心 + 插件清单」成为可执行结构。

### Modified Capabilities

（无——`pack-console`/`pack-native-dashboard` 的资产纪律不动；本 change 在其上加装载契约。）

## Impact

- 代码：`lib/plugin-contribution-spec.js`（扩展 `facetPlugin` 段校验）；新 `facet/plugin-host.js`（装载器）；`facet/index.js`（启动序列改为插件化）；`facet/cli/facet.js`（`plugin` 子命令）；pack-store（安装时读 `facetPlugin` 段并登记）。
- 数据：插件清单（已装 + 启停）落在既有 packs.db（不新建库）；装载事件进既有台账模式。
- 首个实例：tide dashboard 插件化（从 pack `dashboard` 段提升，注册表条目不变）。
- 与 ADR-0007 的关系：本 change 是 D3（插件机制先例复用）与 D2（差异收敛为清单）的实现；`decouple-local-from-registry` 是 D5（零依赖判据）的实现，两者可并行。
- **Non-goals**：不做插件市场计费；不做热卸载回滚到任意历史版本（首版只允许「禁用」回退）；不改 dsh plugin supply 的 bundle 机制（那是 harness 层插件，本 change 是 facet 能力层插件，两层关系文档写清）。
- 风险：插件路由与核心路由命名冲突（前缀隔离 + 装载时校验）；插件声明谎报贡献（白名单校验 + 审计）；插件携带 UI 资产扩大供应链面（复用 pack-native-dashboards 的四门：CSP/知情/体积/哈希）。
