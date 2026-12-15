# tide-role-quality-loop Specification

## Purpose
TBD - created by archiving change tide-role-quality-loop. Update Purpose after archive.

## Requirements

### Requirement: Role quality is measured from the ledger and alarms on regression

按 role 聚合的质量读数（回合数/ok率/incomplete率/超时空转率/首轮通过率）MUST 从
台账事件计算且分母同时输出；样本不足 MUST 标注 insufficient 而非给率。读数跌破
阈值 MUST 产具名告警行（role+metric+value+threshold），且 MUST NOT 自动改动
persona（决策归人或提案岗）。

#### Scenario: small sample yields no verdict

- **GIVEN** 某 role 近 7 天回合数 < 阈值 N
- **WHEN** 运行质量读数
- **THEN** 该 role 标 insufficient 且 rate=null（不出假结论）

#### Scenario: regression alarms by name

- **GIVEN** implementer 空转率 36% 且阈值 30%
- **WHEN** 下一轮 drive 巡检
- **THEN** 产出具名告警行；阈值内不产行
