# Design

## Context

见 proposal.md — Why。事实基线：

- `lib/plugin-contribution-spec.js`：贡献类校验已存在（`ALLOWED_CONTRIBUTIONS=["skill","ui","service"]`，`tool` 禁止有明确理由）；`validateSupplyManifest` 是校验入口。
- `facet/index.js` 的 14 组路由全部写死在启动序列（`register*Routes`）；无装卸能力。
- pack 安装（`pack-store.js`）已落盘 skill.files；`pack-native-dashboards`（在途）定义 pack 资产托管。
- 供给域 `SUPPLY_SPECIES` 已有 `plugin` 物种但无宿主消费。
- 蓝图 `product-blueprints/facet-core.yaml` 定义三条故事与判据（ac-oct-2 的 `git grep hosted|isCloud|PAAS_MODE` 零命中是硬判据）。

## Goals / Non-Goals

**Goals:**
- `facetPlugin` 段 + 校验（复用 contribution spec）
- 装载/启停/列表，热生效，半装回滚
- 路由前缀隔离、核心不可覆盖
- 执行适配器插件化（`exec-local`/`exec-k8s`）
- 装/卸/启停审计
- tide-dashboard 作为首个插件

**Non-Goals:**
- 插件计费/市场；任意版本回滚（只允许禁用回退）；dsh bundle 层插件（那是 harness 层）；不改 console/dashboard 资产纪律。

## Decisions

### D1 `facetPlugin` 段扩在 contribution spec 上，不另造 spec 文件

**选择**：`lib/plugin-contribution-spec.js` 加 `validateFacetPlugin(entry)`（`id/provides/contributes/requires`），`contributes` 复用 `ALLOWED_CONTRIBUTIONS`。

**理由**：同一份白名单纪律只有一处；另造会裂成两份（本仓已多次踩过第二真源）。

### D2 路由组注册表在核心，插件只报声明

**选择**：插件 manifest 声明 `provides.routes: ["/audit/*"]`；宿主装载时校验前缀命名空间（`/<pluginId>/`），然后把插件导出的 routes 挂载。核心持注册表；插件代码经「安装时声明的 entry 文件」动态 import——**核心不静态 import 任何插件**。

**理由**：满足 ac-oct-2 判据（核心零 `hosted` 分支、零插件静态依赖）；热装卸可行。

### D3 执行适配器走 facet-kernel 的 harness 路由

**选择**：`exec-local`/`exec-k8s` 作为插件注册到 facet-kernel 的 harness registry（`ADAPTER_CAPABILITIES` 既有契约）；facet-core 只持 kernel 句柄。

**理由**：kernel 本来就是「宿主无关执行底座」；适配器是它的既有概念，不新造。

### D4 半装回滚用「先落 staging 再换指针」

**选择**：装载 = 校验 → 落盘 staging 目录 → 注册表指针切换（原子）→ 事件；任一步失败删 staging，注册表不动。

**理由**：与 pack-store 的原子落盘纪律一致；避免半装。

### D5 tide-dashboard 提升为插件是验收对象

**选择**：tide-coding-fleet pack 的 `dashboard` 段同时声明 `facetPlugin: { id: "tide-dashboard", provides.surfaces: ["tide-dashboard"] }`；宿主两段都认（dashboard 段=资产托管，facetPlugin 段=装载登记）。

**理由**：一个实例验证两条机制的衔接（资产托管 + 插件登记），且它就是用户关心的 dashboard。

## Risks / Trade-offs

| 风险 | 缓解 |
|------|------|
| 插件动态 import 的路径安全 | 只允许包内 entry 文件（复用 safePackagePath + realpath containment） |
| 热卸载时 in-flight 请求 | disable 先摘路由再等待/丢弃；首版接受「卸载瞬间 404」 |
| 插件声明谎报 contributes | 白名单校验 + 审计事件；谎报不获得能力（装载只挂声明的面） |
| facet/index.js 大改引入回归 | 启动序列改造按「核心路由先、插件路由后」顺序；既有 14 组路由的回归哨兵必须全绿 |

## Migration Plan

1. `validateFacetPlugin` + 单测（三负例：无前缀/覆盖核心/tool 贡献）。
2. `facet/plugin-host.js`：staging 装载、注册表、启停、事件。
3. `facet/index.js` 启动序列改造（核心路由不变，插件路由后挂）。
4. `facet/cli/facet.js`：`plugin add/remove/list/enable/disable`。
5. tide-dashboard 双段声明 + 装载验收（三通道）。
6. 回归哨兵全绿 + `git grep` 判据（ac-oct-2 先行自检）。
7. 归档。

## Open Questions

- 插件 entry 文件的执行权限（首版允许任意 JS，经白名单与审计；沙箱化另议）。
- 与 dsh plugin supply 两层的文档对照（实施时补一节到 README 或 docs）。
