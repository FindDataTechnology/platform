# deploy-substrate Specification

## Purpose
TBD - created by archiving change logto-manifest-out-of-paas-tide. Update Purpose after archive.

## Requirements

### Requirement: 源仓 MUST NOT 保留部署清单副本

paas-tide 作为产品源码仓 MUST NOT 在 `all-services/prod/` 保留 Logto 与其 PG 的部署清单；
部署清单真源是 `fd-infra-deploy`。

#### Scenario: 误落点被清除
- **WHEN** 检查 paas-tide 工作树或 gitee/main 的 `all-services/prod/`
- **THEN** `logto.yaml` 与 `logto-pg.yaml` 不存在

#### Scenario: 公开快照禁品闸不再被清单点名
- **WHEN** 运行 `make-public-snapshot` 的禁品扫描
- **THEN** 命中列表不含 `all-services/prod/logto*.yaml`
