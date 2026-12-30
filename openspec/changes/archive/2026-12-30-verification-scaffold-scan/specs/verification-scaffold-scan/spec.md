# verification-scaffold-scan Specification

## Purpose

进入一个领域前必须先回答四问：有没有可执行校验器、覆盖到哪、单次成本、目标能否降成可测指标。两个死法要提前判死：校验器拿不到（分层标注）、目标不可测（要求签指标契约），不静默降级。

## ADDED Requirements

### Requirement: acc-us-vs-domain-scan-1 证据

四问结论齐全、来源等级映射正确、单次校验成本可见。

#### Scenario: local 源得 L1 且四问齐全

- **WHEN** 运行 `node scripts/probe-verification-scan.mjs --story us-vs-domain-scan --scenario acc-us-vs-domain-scan-1`
- **THEN** 退出 0 并输出 `pass us-vs-domain-scan.acc-us-vs-domain-scan-1`：`verifier_source=local` 的 `domain-spec/1` 经 `scan` 输出 `schema=verification-scan/1`，含 `q1_verifier`、`q2_coverage`、`q3_cost`、`q4_measurable` 四问答案；`grade=L1`；`q3_cost` 呈现 `cost_per_run` 值与单位；`next` 非空并指向判定核入口；`delegated` 与 `literature` 各跑一次分别得 `grade=L2` 与 `grade=L3`，证明映射不是常量

### Requirement: acc-us-vs-domain-scan-2 证据

目标不可测时输出 blocked、要求先签指标契约、不静默降级也不生成样板。

#### Scenario: 目标不可测则 blocked 并要求签指标契约

- **WHEN** 运行 `node scripts/probe-verification-scan.mjs --story us-vs-domain-scan --scenario acc-us-vs-domain-scan-2`
- **THEN** 退出 0 并输出 `pass us-vs-domain-scan.acc-us-vs-domain-scan-2`：`target.measurable=false`、`target.text=更好用` 的 spec 得 `verdict=blocked`、`next.requiresContractSignature=true`、待签字段含 `metric`/`unit`/`tolerance`/`owner`、`templateGenerated=false`，`verdict` 不等于 `draft`；同 spec 改 `measurable=true` 并补 `metric/unit/tolerance` 后重跑得非 `blocked`，证明 blocked 来自目标不可测而非恒返回 blocked
