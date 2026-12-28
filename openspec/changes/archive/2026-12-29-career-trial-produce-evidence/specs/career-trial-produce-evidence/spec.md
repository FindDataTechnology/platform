# career-trial-produce-evidence Specification

## Purpose

锁定 career 蓝图 `us-a-trial-produce`（agent 代候选方完成试作交付并留证）的故事证据口径：以本仓 `scripts/trial-produce.mjs`（内核 `lib/trial-produce.js`）的试作边界确认、边界内执行、越界拒绝、本地履约记录与陈旧扫描的真实输出为证据源，判定「三件套已确认时交付物与停止点严格按边界、产出可复跑证据、越界请求拒绝并回报」与「试作结果提交对方时同步进本地履约记录（承诺 id+判据版本+证据+日期）且陈旧可追溯」两条验收场景，并登记 `acceptance.yaml` 声明与蓝图 `links.changes` 双侧关联。

## ADDED Requirements

### Requirement: 三件套已确认时在边界内交付并产出可复跑证据，越界请求拒绝并回报

试作交付 MUST 先校验确认过的试作三件套边界（交付物清单+停止点、付费与否显式写明、知情同意含归属/用途/双方确认/确认时间）；三件套齐备时 `confirm` SHALL 返回 confirmed 与内容寻址边界 id，`produce` MUST 在确认边界内交付全部交付物，交付物集合/顺序与停止点严格等于确认边界，每件交付物落盘且 sha256 与证据一致、证据命令实跑 exitCode=0（证据含命令或路径）；三件套缺任一 MUST 返回 `refused`/`BOUNDARY_INCOMPLETE` 并点名缺项、执行 0 项且不落盘；边界外请求（未知交付物、追加范围、越过或改动停止点）MUST 返回 `rejected`/`OUT_OF_BOUNDARY` 并逐项回报原因、执行 0 项且不落盘。

#### Scenario: 三件套确认后在边界内交付并拒绝越界请求

- **GIVEN** 试作三件套齐备：承诺 `cm-trial-20261228`、判据版本 `v1`、交付物 `d1`/`d2`、停止点「做到可评审草稿与复跑命令为止，不做部署与对外发布」、`paid:{paid:false}` 显式写出、知情同意双方确认且带确认时间
- **WHEN** 运行 `node scripts/test-career-stories.mjs --story us-a-trial-produce --scenario acc-a-trial-1`
- **THEN** 退出 0 并输出 `pass us-a-trial-produce.acc-a-trial-1`：`confirm` 返回 confirmed 且边界带 `tb-*` 内容寻址 id；`produce` 在确认边界内交付 2 件交付物，集合/顺序与停止点严格等于确认边界，每件落盘文件存在且 sha256 与证据一致、证据命令实跑 exitCode=0；越界请求（未知交付物 `d9`、追加「加做生产部署并上线」、越过停止点）返回 `rejected/OUT_OF_BOUNDARY` 并回报三类原因、执行 0 项、不落盘；三件套缺 `paid` 返回 `refused/BOUNDARY_INCOMPLETE`、`missing` 点名 `paid` 且不开工落盘

### Requirement: 试作结果提交对方时同步进本地履约记录且陈旧可追溯

试作结果提交对方时 MUST 同步写入本地履约记录（schema `trial-produce/v1`），记录必带承诺 id、判据版本、可复跑证据（命令/路径）、日期、提交对象与内容寻址记录 id（`fr-*`）；同内容重复提交 SHALL 返回原记录（`added:false`）不改写既有结论；判据升版（`criterion_bumped(...)`）或记录到期（`expired(...)`）时 `stale-scan` MUST 标 `stale` 并追加 `staleReasons`，读面 MUST 区分 `standing=current|stale`，重复扫描幂等（`changed=0`、账本不变）。

#### Scenario: 试作结果提交对方同时进本地履约记录且陈旧可追溯

- **GIVEN** 边界内试作已交付（`status=delivered`，交付物带可复跑证据），提交对象为「招聘方·试作评审」，日期为 `2026-12-28`
- **WHEN** 运行 `node scripts/test-career-stories.mjs --story us-a-trial-produce --scenario acc-a-trial-2`
- **THEN** 退出 0 并输出 `pass us-a-trial-produce.acc-a-trial-2`：`submit` 写入本地履约记录，记录含 `id=fr-*`、`commitmentId=cm-trial-20261228`、`criteriaVersion=v1`、`date=2026-12-28`、`submittedTo=招聘方·试作评审` 与不少于 2 条带 `command`/`path` 的证据；`read` 新记录 `standing=current`；判据升版 `stale-scan --criteria cm-trial-20261228=v2` 标 stale 且 `staleReasons` 含 `criterion_bumped(v1->v2)`、读面 `standing=stale`/`counts.stale=1`；重复扫描 `changed=0`（幂等）

### Requirement: 场景声明与蓝图双侧登记

`openspec/changes/career-trial-produce-evidence/acceptance.yaml` SHALL 以 `command-succeeds` 声明上述两条场景并指向可复跑探针；`product-blueprints/career.yaml` 的 `us-a-trial-produce` MUST 在 `links.changes` 登记 `career-trial-produce-evidence`，且故事 `status` 保持 `ready`（verified 由 Tide gate/verdict 按场景证据判定，不手改）。

#### Scenario: 声明与蓝图双侧登记可校验

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs career-trial-produce-evidence` 与 `node scripts/check-product-blueprint.mjs --strict product-blueprints/career.yaml`
- **THEN** 前者输出 `career-trial-produce-evidence: 2 scenario declaration(s) valid`（exit 0），后者输出 `product-blueprints/career.yaml: OK — 23 story(ies), version 20`（2026-12-29 归档时基线；strict 通过，exit 0）