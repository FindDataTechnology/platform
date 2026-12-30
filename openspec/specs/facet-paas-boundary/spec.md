# facet-paas-boundary Specification

## Purpose
TBD - created by archiving change tide-facet-paas-separation. Update Purpose after archive.

## Requirements

### Requirement: 判据引擎独立于两条产品线

验收判据引擎 SHALL 以独立包（`@finddatatechnology/facet-acceptance`）发布并被
paas 调度面与 facet CLI 共同依赖；paas 代码 MUST NOT 通过相对路径 import
`facet/` 目录下的实现文件。

#### Scenario: 相对路径 import 归零

- **WHEN** 对 server/ scripts/ lib/ 执行 `grep -r "facet/acceptance"`（shim 除外）
- **THEN** 命中数为 0
- **AND** 判据引擎全部测试经新包路径通过

### Requirement: facet 的发布失败不冻结 paas 的发版

facet 面（`facet/**`）的变更 MUST NOT 触发 paas 的 image workflow；facet 服务镜像
SHALL 有独立 workflow（paths 过滤 `facet/**`）。

#### Scenario: 路径隔离（负例先行）

- **WHEN** 只改 `facet/web` 下文件并推送
- **THEN** paas image workflow 不触发；facet image workflow 触发
- **AND** 改 `server/` 仍照常触发 paas image（对照）

### Requirement: 市场面归属必须有边界账

`gateway/` 四件套（packs / supply-store / vendors / market）的归属 SHALL 先产出
边界账（每模块消费者清单 + 建议归属 + 拆分代价），经主人裁决后才进入搬迁施工。
MUST NOT 在边界账缺位时直接挪模块。

#### Scenario: 边界账缺位不得搬迁（负例）

- **WHEN** 有人直接移动 gateway/ 下模块而没有先产出边界账与主人裁决
- **THEN** review MUST block 并点名缺失的边界账
- **AND** 边界账存在时，每模块须带消费者清单（文件:行）与建议归属
