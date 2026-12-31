# content-ledger-consistency Specification

## Purpose

把「平台状态只有一份真源」落成可机检的台账一致性检查：读发布清单与波次状态文件，
按作品归并；同一作品两处登记要点名作品与两处取值，一处已发布而另一处仍审核中要判红并
附最后一条回执的时间与原文。

## ADDED Requirements

### Requirement: 同一作品两处登记必须点名并判红

`checkLedgerConsistency(records)` MUST 按作品（`platform|format|domain`，无领域时 `platform|title`）归并记录；
同一作品出现多于一条记录时 MUST 产出 `duplicate_across_ledgers`（跨台账）或 `duplicate_within_ledger`（同台账）发现，
`places[]` 逐处给出 ledger、原始状态、审核状态、时间与原文；CLI MUST 以非零退出码结束。

#### Scenario: A1 状态文件与发布清单各登记一次

- **WHEN** 同一作品在 `publish-manifest.json#domainPublications` 与 `wave-c-status.json#published` 各有一条记录
- **THEN** CLI 退出码为 1，报告点名该作品（`小红书|图文|ERP`）并列出两处的 ledger、状态取值与原文

### Requirement: 状态冲突给出最后一条回执的时间与原文

一处记录状态类为 `published`、另一处为 `reviewing` 或 `submitted` 时，MUST 产出 `status_conflict` 发现，
并给出该作品最后一条回执（时间最新；同刻并列取审核中/已提交的那条）的时间 `at` 与原文 `raw_text`，CLI 退出码为 1。
同一作品仅一处登记且状态一致时，verdict MUST 为 `pass`，CLI 退出码为 0。
缺 manifest / 坏 JSON / 缺参数 MUST 分别以 `LEDGER_FILE_MISSING` / `LEDGER_FILE_INVALID` / `LEDGER_MANIFEST_REQUIRED` 或退出码 2 报错。

#### Scenario: A2 后台回执仍审核中，另一处记为已发布

- **WHEN** 台账中一处把作品记为 `published`，而另一条时间更晚的回执为 `submitted_reviewing`（原文「笔记管理显示：审核中，暂不可见」）
- **THEN** 检查判红并输出 `[status_conflict]`，`最后一条回执: at=2026-12-31T01:05:00+08:00` 与原文逐字出现
