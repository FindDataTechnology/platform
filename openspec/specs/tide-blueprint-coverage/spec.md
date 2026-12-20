# tide-blueprint-coverage Specification

## Purpose
TBD - created by archiving change add-blueprint-gap-scan. Update Purpose after archive.

## Requirements

### Requirement: drive 常规轮扫描蓝图领域缺口并落建议事件

`tide drive` 的每一非 dry-run 轮 SHALL 计算「`web/public/domains.json` 登记、但
`product-blueprints/*.yaml` 的 `uses.domains` 未覆盖、且未被 `openspec/changes/*/tasks.yaml`
（不含 `archive/`）的 `files[]` 以 `product-blueprints/<domain>.yaml` 形态认领」的领域清单。
清单非空且与本轮之前最新一条 `drive.proposal_suggestions` 事件的 `gaps` 不同时，SHALL 向
`wave_events` 写入恰好一条 kind=`drive.proposal_suggestions`、wave_id=`drive` 的事件，
detail 含 `gaps` 数组；清单为空或与上一条相同 SHALL NOT 写入。扫描失败（文件缺失/解析错误）
SHALL 只打印警告并继续本轮派发，MUST NOT 阻断 drive。

#### Scenario: 未覆盖领域进建议清单并落事件
- **WHEN** domains.json 含未覆盖且在途未认领的领域，且 wave_events 中不存在同 kind 事件或其 gaps 与本次不同
- **THEN** drive 写入一条 `drive.proposal_suggestions` 事件，detail.gaps 含全部此类领域 id，并打印人类可读建议行

#### Scenario: 在途认领的领域不进建议清单
- **WHEN** 某未覆盖领域已被 `openspec/changes/<in-flight>/tasks.yaml` 的 `files[]` 以 `product-blueprints/<id>.yaml` 认领
- **THEN** 该领域 MUST NOT 出现在本次 gaps 中

#### Scenario: 无缺口或清单未变时不写事件
- **WHEN** gaps 为空，或 gaps 与上一条 `drive.proposal_suggestions` 事件的 gaps 逐项相同
- **THEN** drive SHALL NOT 写入新事件

#### Scenario: dry-run 只打印不落账
- **WHEN** `tide drive --dry-run` 且存在缺口
- **THEN** drive 打印建议清单但 SHALL NOT 向 wave_events 写入任何行

### Requirement: 缺口决策为无副作用的可测试纯函数

缺口扫描 SHALL 以独立模块（`scripts/lib/blueprint-gap-scan.mjs`）的纯函数形式实现：
`blueprintGapScan({ domains, blueprints, claimedDomains })` 返回 `{ gaps, covered, claimed }`，
`gaps` 保持入参 `domains` 的原序；`claimedDomainsFromPlans({ plans })` 从 plan 的 `files[]`
抽取认领领域 id。二者 MUST NOT 执行 sqlite、网络或文件 IO，可被 `node --test` 零副作用覆盖。

#### Scenario: 全覆盖返回空清单（负向对照）
- **WHEN** 每个 domain 都出现在某份蓝图的 `uses.domains` 中
- **THEN** `blueprintGapScan` 返回 `gaps: []`

#### Scenario: 全部被认领返回空清单（负向对照）
- **WHEN** 未覆盖领域全部出现在 claimedDomains 中
- **THEN** `blueprintGapScan` 返回 `gaps: []`

#### Scenario: 认领只取非归档 plan 的蓝图文件
- **WHEN** plans 含 `files: ["product-blueprints/erp.yaml", "openspec/changes/x/tasks.md"]`
- **THEN** `claimedDomainsFromPlans` 返回 `["erp"]`，非蓝图路径被忽略
