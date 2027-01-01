# ability-layering-gate Specification

## Purpose

把「pack 只当解决方案、能力只在 Ability 层」从架构共识落成一条可反复执行的判据：
编排型方案必须声明它挂哪些 ability，混装必须带拆分计划，同一个能力不许在多个包里各存一份，
声明的 ability 必须真的能解析——没有能力目录核对时必须如实报 `unknown`，不得当作通过。

## ADDED Requirements

### Requirement: 编排型方案必须声明能力引用

系统 MUST 把 `team.state=present` 或 `badge=blueprint` 的 pack 判为 solution（领域解决方案）；
solution 若未在 `manifest.uses.abilities`（或 `manifest.abilities`）声明任何 ability，MUST 判 `R1 fail` 并以非零码退出。
以 `manifest.skills` 内嵌技能替代能力声明的 solution MUST 同样被 `R1` 拦住。

#### Scenario: A1 编排型方案内嵌技能而不声明 ability

- **WHEN** 一个 `badge=blueprint`、`team.state=present`、manifest 只带 `skills` 而无 `uses.abilities` 的包被闸扫描
- **THEN** 产出 `R1 fail`，说明该 solution 内嵌了几个 skill 且无能力声明，进程退出码非零

### Requirement: 混装与跨包重复必须给出可处置告警

系统 MUST 把既非 solution 也非单职责 toolkit（skill ≤ 2）的包判为 bundle；
bundle 的 skill 数超过阈值（当前 3）时 MUST 产出 `R2 warn` 并指明需拆分或退役。
同一 skill 名出现在两个及以上 pack 的 manifest 中时，MUST 产出 `R3 warn` 并列出所在包，提示上收到 Ability 层。

#### Scenario: A2 混装包超阈值与跨包重复技能

- **WHEN** 一个 `badge=assistant` 且带 4 个技能的包、以及两个各带同名技能的包同时被闸扫描
- **THEN** 前者产出 `R2 warn`（写明 skill 数与阈值），后者产出 `R3 warn`（写明重复 skill 名与涉及的包）

### Requirement: 能力引用必须可解析，无目录时判 unknown

系统 MUST 在提供能力目录（`--ability-source`，URL 或 JSON）时校验 solution 声明的每个 ability 是否存在；
缺失任一 MUST 判 `R4 fail` 并列出未注册项。
未提供能力目录时，声明了 ability 的 solution MUST 判 `R4 unknown`，且 `unknown` MUST NOT 被计入通过、MUST NOT 把退出码改写为 0。

#### Scenario: A3 提供能力目录且引用全部可解析

- **WHEN** 以 `--packs-fixture` 回放一个声明 `ab-core`/`ab-ledger` 的 solution 与一个单职责工具包，并以 `--ability-source` 提供含这两个 id 的目录
- **THEN** 无任何 R4 违规，`fail=0`、`warn=0`、`unknown=0`，退出码为 0

#### Scenario: A4 引用了目录里不存在的 ability

- **WHEN** solution 声明 `ab-core` 与 `ab-ghost`，而目录只含 `ab-core`/`ab-ledger`/`ab-report`
- **THEN** 产出 `R4 fail` 且明细列出 `ab-ghost`，退出码非零

#### Scenario: A5 未提供能力目录

- **WHEN** 同一批 pack 不带 `--ability-source` 运行
- **THEN** 每条声明了 ability 的 solution 产出 `R4 unknown`，汇总里 `unknown` 计数非零，报告写明"没有能力目录可核对"

### Requirement: 判据自带离线自检

系统 MUST 提供 `--self-test`，用内置样本证明 R1–R4 各自会触发、合规样本零违规，且自检通过时退出码为 0。
自检 MUST NOT 依赖网络或线上注册表。

#### Scenario: A6 离线自检

- **WHEN** 执行 `python3 scripts/lint-pack-ability-layering.py --self-test`
- **THEN** 输出 `self_test=pass`、覆盖 6 个样本，退出码 0；任一规则失效时输出 `self_test=fail` 并列出未命中的样本

### Requirement: 基线棘轮只拦新增，不阻断历史欠账

系统 MUST 支持 `--baseline <json>` 与 `--write-baseline <json>`：基线文件记录各规则的当前计数（`counts`），
运行 MUST 只在任一规则计数**超出基线**时以非零码退出；与基线持平或计数下降 MUST 放行。
基线文件 MUST 由实测生成（`--write-baseline`），不得手写期望值。

#### Scenario: A7 持平放行与新增拦截

- **WHEN** 以线上实测基线（R1 15 / R2 16 / R3 13）运行分层闸，另以一份引用了不存在 ability 的样本再跑一次
- **THEN** 前者增量为空、退出码 0；后者报增量 `R4 +1` 并以非零码退出（历史欠账不阻断，新增必拦）
