# facet-market Specification

## Purpose
TBD - created by archiving change facet-market-boundary. Update Purpose after archive.

## Requirements

### Requirement: The market surface belongs to the facet line as a workspace package

市场面（pack 注册表/市场/供给/供应商）SHALL 归属 facet 线，以 workspace 包
`packages/facet-market` 承载；paas 与 fd-payments MUST 从包消费（同仓 workspace
依赖），不得再对 `gateway/packs.js`、`gateway/market.js` 源码直 import。
facet 的服务镜像 workflow MUST 覆盖该包路径；paas 的 image workflow MUST 忽略
该包路径（市场面改动不冻结 paas 出片）。

#### Scenario: package carries the market surface

- **GIVEN** `packages/facet-market/src/packs.js` 与 `market.js`（原样搬迁）
- **WHEN** 运行包内测试
- **THEN** 全绿且导出与旧 `gateway/packs.js`、`gateway/market.js` 的 shim 逐名相等

#### Scenario: consumers import the package, not the source file

- **GIVEN** paas `server.js`、`facet/index.js`、`fd-payments/src/*`
- **WHEN** grep 旧相对 import（`./gateway/packs.js` / `../gateway/market.js`）
- **THEN** 零命中（shim 自身实现除外）

#### Scenario: market changes never trip the paas image workflow

- **GIVEN** 一次只改 `packages/facet-market/**` 的推送
- **WHEN** GitHub Actions 求值 workflow 路径过滤
- **THEN** `facet-image.yml` 触发；`image-publish.yml`（paas）不触发
