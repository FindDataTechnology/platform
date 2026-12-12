# pack-skill-provenance Specification

## Purpose
TBD - created by archiving change pack-skill-provenance. Update Purpose after archive.

## Requirements

### Requirement: vendor 技能必须携带不可变来源

`skills[]` 的 `provenance.kind=vendor` MUST 携带 `origin`（上游仓库或目录 URL）、`revision`（40 位 commit 或签名 tag）、`license`（SPDX 标识或 `NOASSERTION`）与 `license_text`/`license_file` 之一。`revision` 为分支名、`HEAD`、`main`、`latest` MUST 被拒收。缺 origin、revision、license 任一 MUST 使发布 preflight 失败。`kind=inline` MAY 省略 provenance；`kind=external` 沿用 `external-skill-sources` 的安装 provenance。

#### Scenario: 合规 vendor 技能通过

- **WHEN** 一个技能声明 `kind=vendor`、`origin=https://github.com/obra/superpowers`、`revision=<40 位 commit>`、`license=MIT`
- **THEN** 发布 preflight 通过，读面显示来源、commit 与 license

#### Scenario: 缺 license 判红

- **WHEN** 一个 vendor 技能没有 `license` 字段
- **THEN** preflight 失败并点名技能与缺失字段，不发布该 pack

#### Scenario: 分支名不是版本

- **WHEN** `revision` 写 `main`、`HEAD` 或 `latest`
- **THEN** 校验失败并说明必须是不可变 commit 或签名 tag

#### Scenario: inline 技能不受影响

- **WHEN** 一个 pack 的技能 `kind=inline` 且没有 provenance
- **THEN** 校验与发布行为与引入本字段前一致

#### Scenario: external 沿用市场 provenance

- **WHEN** 一个技能 `kind=external`，由 external-skill-sources 安装
- **THEN** 其 source/origin/license 从安装记录读取，不要求 pack 重复声明

### Requirement: license 头必须保留

vendor 技能的 `files` 若含上游 license header，物化与发布 MUST 保留原文；preflight MUST 比对 pack 内文件与 `license_text`/`license_file`，缺失、删除或改写 header SHALL 判红。

#### Scenario: header 原样落地

- **WHEN** 一个 MIT vendor 技能的脚本首行含 `SPDX-License-Identifier: MIT`
- **THEN** 物化后的脚本仍含该行，preflight 比对通过

#### Scenario: 剥头被拒

- **WHEN** pack 内的 vendor 脚本删掉了上游 license header
- **THEN** preflight 判红并点名文件与缺失 header

### Requirement: provenance 可读且不改变运行

读面 SHALL 返回每个技能的 `origin`、`revision`、`license` 与 `kind`；运行时 SHALL 只按 `SKILL.md` 与 `files` 加载技能，MUST NOT 因 provenance 改变工具面、技能触发或可见性。provenance 缺失时读面 SHALL 明确标 `inline`（无外部来源），不显示空白或编造来源。

#### Scenario: 读面展示来源

- **WHEN** 查询一个已发布 pack 的技能清单
- **THEN** 每个 vendor 技能带 origin/revision/license，inline 技能标 `kind=inline`

#### Scenario: 来源不改工具面

- **WHEN** 同一个技能分别以 inline 与 vendor（同正文）发布
- **THEN** 两次装台后的工具面与触发行为一致，只有 provenance 读面不同
