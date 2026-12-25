# progress-digest Specification

## Purpose
用户 2026-12-13 深夜点破：「需要做一个方案，让人和 ai 都能很快的理解项目的进展，现在显然做的不太好」。

## Requirements

### Requirement: 一条命令回答「进展如何」，人读版 ≤30 行

`tide digest` MUST 一次输出四段：产品面 / 在做什么 / 卡在哪 / 需拍板。人读版 MUST ≤30 行；超出部分 MUST 落在 `--full`。

#### Scenario: 默认输出
- **WHEN** 执行 `tide digest`
- **THEN** 输出恰含四个段头且总行数 ≤30

#### Scenario: 负例：读不到台账
- **WHEN** 台账文件不存在
- **THEN** 输出「判不出：台账缺失 <path>」并 exit 2，MUST NOT 输出全零的正常样子

### Requirement: 卡在哪按缺失项归类，判据取 gate 事件原文

每条卡的非通过项 MUST 取自最近一次 `task.gate` 事件的 checks；归类 MUST 覆盖 ci/acceptance/openspec/其它四类，无 gate 记录的卡 MUST 单列「判不出」。

#### Scenario: 只缺 ci 的卡
- **WHEN** 某卡最新 gate 的 checks 中仅 `ci` 非 pass
- **THEN** 该卡计入「等 CI 判词」，MUST NOT 计入 acceptance

#### Scenario: 负例：无 gate 记录
- **WHEN** 某卡没有任何 task.gate 事件
- **THEN** 计入「判不出（无 gate 记录）」，MUST NOT 静默并入任一类别

### Requirement: `--json` 与 dashboard 同源

`tide digest --json` MUST 输出与 buildBoard 同源的产品面字段（stories/verified/ready/draft），MUST NOT 自行重算蓝图。

#### Scenario: 产品面一致性
- **WHEN** 同日分别执行 `tide digest --json` 与 `tide blueprint list --json`
- **THEN** 两者的 verified/ready/draft 总数一致
