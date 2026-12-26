# spec-driven-harness Specification

## Purpose
TBD - created by archiving change facet-spec-harness-contract. Update Purpose after archive.

## Requirements

### Requirement: Spec-Driven Harness 契约层（故事声明 + change 开工前解析）

声明了 `harness_contract` 的蓝图故事 MUST 在 change 的 `harness-contract.yaml` 中逐项解析 `required_capabilities`、`boundaries`、`legacy_touchpoints` 与 `invariants`。`reuse` 能力 MUST 携带 `ref` 且账本中状态为 `ready`；`new` 能力 MUST 携带 `ref` 与 `tests`；每个遗留触点 MUST 提供 `adapter` 与 `characterization`；MUST 确认边界与不变量并给出 `verified_by`。缺失或未解析 MUST 产出对应错误码并使 `check-product-blueprint.mjs changes --strict` 失败。未声明 `harness_contract` 的旧故事 MUST 不启用契约门禁；已归档历史 change 缺契约 MUST 仅记 warning/archivedDebt。

#### Scenario: 契约缺失/能力未就绪/旧设施未适配即红

- **WHEN** open change 未提供 `harness-contract.yaml`，或 reuse 能力不在 ready 账本、缺失 ref，或遗留触点缺 adapter/characterization
- **THEN** 契约审计输出 `HARNESS_CONTRACT_MISSING`、`CAPABILITY_NOT_READY`、`CAPABILITY_REUSE_REF_MISSING`、`LEGACY_ADAPTER_MISSING`、`LEGACY_CHARACTERIZATION_MISSING` 等错误；changes 校验退出非零

#### Scenario: 旧故事兼容与归档豁免

- **WHEN** 故事未声明 `harness_contract`，或历史归档 change 缺契约
- **THEN** 不新增门禁 error；归档债务以 warning 呈现

### Requirement: 能力账本与 reuse-first 复用预检

系统 SHALL 提供 `capability-ledger/1`：能力状态 `draft|ready|deprecated`，种类 `tool|script|skill|component|adapter|service|standard`；任何 `ready` 能力 MUST 同时具备 `contract`、`tests`、`sourceRefs`。复用事件 MUST 携带 `capabilityId`、`changeId`、`outcome` 与 `evidenceRef`，非 ready 能力 MUST 拒绝记录复用。`rankReuseCandidates` MUST 对同一输入确定性排序、仅纳入 ready 能力并优先匹配/复用次数。能力与复用事件 MUST 持久化在共享 PostgreSQL（无 SQLite 回退），并通过 `/api/harness/capabilities*` 与 `facet spec capability` 可读写。

#### Scenario: 能力就绪门槛与复用记录

- **WHEN** 注册缺契约/测试/源码的 ready 能力；或对非 ready 能力记录复用；或按 query 运行复用预检
- **THEN** 分别返回 `CAPABILITY_CONTRACT_MISSING`/`CAPABILITY_TESTS_MISSING`/`CAPABILITY_SOURCE_MISSING`、拒绝复用、按确定性顺序返回 ready 候选与审计汇总

### Requirement: 契约审计 CLI

系统 SHALL 提供 `node scripts/tide-audit-contract.mjs [--root <dir>] [--blueprint <id>] [--ledger <pg-url>] [--json]`，输出 `harness-contract-audit/1`，汇总蓝图故事契约声明、open change 解析结果与归档债务，并支持挂载共享 PG 能力账本校验 reuse 能力 ready 状态。

#### Scenario: 审计输出

- **WHEN** 运行 `node scripts/tide-audit-contract.mjs --ledger --json`
- **THEN** 输出含故事/change 契约证据、错误列表与 `ok` 判定；本仓库两个新 change 在能力账本就绪后 `ok=true`
