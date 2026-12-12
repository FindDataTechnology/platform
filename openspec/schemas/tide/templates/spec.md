# Spec Delta

## Purpose

<!-- 新能力才有这一节：1-2 句说明这个能力是干什么的（≥50 字符）。修改既有能力时不要写。 -->

## ADDED Requirements

### Requirement: <行为名>
<用 SHALL/MUST 描述可观测行为，≤500 字符，一条只讲一个行为。>

#### Scenario: <场景名>
- **WHEN** <触发条件>
- **THEN** <可判红的结果>

## MODIFIED Requirements

<!-- 行为变更：整块复制既有 Requirement（含全部 Scenario）再改。少一个旧 Scenario，validate --strict 会点名。 -->

### Requirement: <既有行为名>
<更新后的完整描述。>

#### Scenario: <旧场景名，原名原样保留>
- **WHEN** <触发>
- **THEN** <结果>

#### Scenario: <新增场景名>
- **WHEN** <触发>
- **THEN** <结果>

## REMOVED Requirements

### Requirement: <被移除的行为名>
**Reason**: <为什么移除>
**Migration**: <迁移路径>

## RENAMED Requirements

- FROM: `### Requirement: <旧名>`
- TO: `### Requirement: <新名>`
