# ability-decision-model Specification

## Purpose

ADM（Ability Decision Model）的适配器注册表把候选（重）训练适配器与训练数据 / registry 版本绑定，
支持过 eval gate 的适配器逐级灰度（candidate→shadow→canary→active）与回滚，任何进入 active
的适配器都必须处于当前 registryDigest 的训练覆盖内。

## ADDED Requirements

### Requirement: 适配器记录绑定 registryDigest 并支持灰度推进与回滚

`facet adm adapter register` SHALL 记录带 `baseModel`、`datasetDigest`、`registryDigest`、`eval` report
与 gate 结果的适配器记录；未过 eval gate 的记录 MUST 保持 `status=candidate` 且 MUST NOT 移动 active
指针。`facet adm adapter promote --id … --stage shadow|canary|active` SHALL 仅允许已过 eval gate 的
适配器按 `candidate→shadow→canary→active` 逐级迁移，每次迁移 MUST 追加 `adm-adapter-audit/1` 审计，
且只有 active 迁移推进 active 指针。`facet adm adapter rollback` SHALL 将 active 指针指回旧适配器、
保留新旧适配器记录并追加 rollback 审计。

#### Scenario: 候选适配器逐级 promote 并写审计，rollback 恢复旧适配器

- **GIVEN** 已过 eval gate 的候选适配器记录（含 baseModel / datasetDigest / registryDigest / eval report）
- **WHEN** 执行 `facet adm adapter promote --id … --stage shadow|canary|active` 与 `facet adm adapter rollback`
- **THEN** 状态按 candidate→shadow→canary→active 迁移并写审计；回滚后 active 指针指回旧适配器
  且旧适配器保留

### Requirement: registryDigest 不在训练覆盖内时禁止 promote 到 active

适配器训练覆盖（`registryDigest` / `coveredRegistryDigests`）不包含当前注册表的 `registryDigest` 时，
`facet adm adapter promote --stage active` MUST 以 `ADM_ADAPTER_REGISTRY_UNCOVERED` 拒绝，并 MUST NOT
改变适配器状态、active 指针或写迁移审计；覆盖当前 `registryDigest` 的适配器 SHALL 可正常推进到 active。

#### Scenario: 越界 registryDigest 的适配器被拒绝 promote 到 active

- **GIVEN** 适配器的训练 registryDigest 不在当前注册表 registryDigest 覆盖内且状态已到 canary
- **WHEN** 执行 `facet adm adapter promote --id … --stage active`
- **THEN** 命令非零退出并返回 `ADM_ADAPTER_REGISTRY_UNCOVERED`；适配器保持 canary、active 指针与审计不变