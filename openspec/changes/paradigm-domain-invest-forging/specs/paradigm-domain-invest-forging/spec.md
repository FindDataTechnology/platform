# paradigm-domain-invest-forging Specification

## Purpose

父范式 `solution-pack-consolidation@1` 定的是全仓规则；本 change 定这一域的具体落点与验收。

## ADDED Requirements

### Requirement: 投研域铸造流水线收进 fleet-forging ability，域内不再保留铸造 pack

本域 MUST 有唯一 entry 并写进 `config/paradigm-directories/solution-pack-consolidation/invest-forging.json`；
域内需要上收的包 MUST 出现在 `pendingUplift` 并写明承接 ability，不得写成已完成上收。
折叠包 MUST 带 `supersededBy` 与 `paradigm` 标记。

#### Scenario: A1 本域收敛可复核

- **WHEN** 对该域跑 `node scripts/paradigm-migrate.mjs scan` 与 `lint --baseline`
- **THEN** 该域不再出现 P0 warn，本域折叠包零 P2/P3 违规，整体棘轮 ok=true
