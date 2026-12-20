# Spec Delta: bench-facet-pack

## Purpose

知验台（bench）作为 facet 的官方 pack 与本地基本能力：可像其他 pack 一样装卸到本地、长期使用与管理；本地能力面列出本体 / 尺子 / 金集 / 评测套件四类资产（带版本与 digest）且断网可读；`store.home=customer` 无绑定时报 `awaiting-store-binding` 且不回落平台存储；卸载摘面但本地资产保留。

## ADDED Requirements

### Requirement: bench pack 的本地能力面按四类资产列出清单且断网可读

`packs/bench/` SHALL 是合法 facet 插件包：`manifest.json`（id `bench`）声明 `facetPlugin`（`id: bench`、`provides.routes: ["/bench/*"]`、`provides.surfaces: ["bench-assets"]`、`contributes: ["service", "skill"]`）与 `bench` 块；`facet-plugin/index.mjs` SHALL 挂出 `GET /bench/status` 与 `GET /bench/assets` 两面。`GET /bench/assets` SHALL 列出 ontology、ruler、gold、eval-suite 四类资产，每类带 `version` 与 `digest`，数据取自 `stateDir` 本地台账。未装或卸载后 `/bench/*` MUST 404；卸载 MUST 保留台账；重装同版本 MUST 读回同一版本资产。

#### Scenario: 装后资产清单齐全

- **WHEN** 以插件宿主装载 `packs/bench`
- **THEN** `GET /bench/assets` 返回 200，含 `ontology` / `ruler` / `gold` / `eval-suite` 四类，每类带 `version` 与 `digest`

#### Scenario: 断网可读

- **WHEN** 无外网（读面不发起网络调用）时请求 `GET /bench/assets`
- **THEN** 仍返回 200 且资产清单与联网时逐字段一致

#### Scenario: 卸载摘面且资产保留

- **WHEN** 卸载 `packs/bench`
- **THEN** `GET /bench/assets` 返回 404；`stateDir` 台账仍在；重装同版本后 `GET /bench/assets` 读回同一 `version` 与 `digest`

### Requirement: bench 本地能力面按闭集状态报告存储绑定且不回落

`GET /bench/status` SHALL 返回 `state` 字段，取值 SHALL 属于 `lib/pack-bench.js` 的 `BENCH_REPORT_STATES` 闭集（`bound` / `missing` / `awaiting-store-binding` / `unreachable` / `conformance-failed` / `forked` / `published` / `enrolled` / `already-enrolled`）。当 `bench.store.home=customer` 而部署侧无客户存储绑定时，`state` SHALL 为 `awaiting-store-binding` 且 MUST NOT 回落平台存储（平台存储无新增资产）；当 `store.home=platform` 且平台存储可用时，`state` SHALL 为 `bound`。

#### Scenario: customer 无绑定报 awaiting-store-binding

- **WHEN** `packs/bench` 声明 `bench.store.home=customer` 且部署侧无客户存储绑定
- **THEN** `GET /bench/status` 的 `state` 为 `awaiting-store-binding`，平台存储无新增资产

#### Scenario: platform 存储可用报 bound

- **WHEN** 同一 pack 声明 `bench.store.home=platform` 且平台存储可用
- **THEN** `GET /bench/status` 的 `state` 为 `bound`（与 `customer` 无绑定形成负例对照）

### Requirement: bench pack 的 bench 块校验复用既有契约

`packs/bench/manifest.json` SHALL 通过 `validatePackManifest`（含 `lib/pack-bench.js` 的 `validateBench`）：`bench.mode` 为 `use`，`bench.assets` 含 `ontology`/`ruler`/`gold`/`eval-suite` 四类，`bench.source` 固定 `tier` + `name` + 整数 `version` + `digest`，`bench.store.home` 为枚举值 `platform`。本 change MUST NOT 另造第二套 bench 校验或台账实现。

#### Scenario: manifest 校验通过

- **WHEN** 对 `packs/bench/manifest.json` 调 `validatePackManifest`
- **THEN** 返回空错误数组，且 `facetPlugin` 声明通过 `validateFacetPlugin`

#### Scenario: 缺资产类被拒并点名

- **WHEN** 从 `bench.assets` 删除 `ontology` 或 `eval-suite`
- **THEN** `validatePackManifest` 返回非空错误并点名 `bench.assets`

#### Scenario: 地址形态在枚举前被拒

- **WHEN** `bench.store.home` 写成 `postgres://…` 这类地址
- **THEN** 校验按「地址不是声明」拒绝并解释边界，而不是只报枚举不符