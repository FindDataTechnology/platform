# verification-scaffold-sample-health Specification

## Purpose

健康方向接行业既有 CQL 基准而不是自写临床判断；引擎给不出判词时必须显式 `undetermined`，不得折成 false。

## ADDED Requirements

### Requirement: acc-us-vs-sample-domain-health-1 CQL 三态

筛查区间规则由 CQL 官方参考实现执行，逐患者与外部手算基准比对：一致 pass、相反 fail、缺出生日期 undetermined。

#### Scenario: 三队列三态，且引擎指空不静默回退

- **WHEN** 运行 `node scripts/probe-verification-sample-health.mjs --scenario acc-us-vs-sample-domain-health-1 --allow-env-gated`
- **THEN** 有引擎时退出 0 并输出四条 `pass`：`cohort-clean.json` → `pass cohort_match (cohort_match: 3/3 与手算基准一致)`；`cohort-shifted.json` → `fail cohort_match (cohort_mismatch: p2 expect=false got=true)` 退出 1；`cohort-missing-dob.json` → `undetermined cohort_match (evidence_incomplete: p4 ...)` 退出 1；把 `CQL_EXECUTION_DIR` 指到空目录 → `undetermined ... (no_verifier ...)` 且不回退到别的引擎。无引擎机器上只输出 `env_gated ... ok-with-explicit-gate`，输出中不出现 `pass `

### Requirement: acc-us-vs-sample-domain-health-2 零配置起样板

健康模板可由 `ability-init` 一条命令起出，manifest 指向本领域指标，换队列即换证据、不需要改 check.mjs。

#### Scenario: 起样板并换队列复跑

- **WHEN** 运行 `node scripts/probe-verification-sample-health.mjs --scenario acc-us-vs-sample-domain-health-2 --allow-env-gated`
- **THEN** 退出 0 并输出三条 `pass`：`ability-init --template health-screening-age --out <tmp>` 退出 0 且目标目录含 `check.mjs`；生成的 `manifest.yaml` 的 `contract.metric` 为 `cohort_match`（不是首案的风量指标）；对该样板跑 `missing-dob` 队列得到 `undetermined cohort_match (evidence_incomplete ...)` 且退出 1
