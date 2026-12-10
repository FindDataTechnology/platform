# Spec Delta

## ADDED Requirements

### Requirement: 判据与完成裁定的权威在 work 路由

流程层 SHALL 只声明站点与判据引用；判据的 kind 闭集、求值实现与完成裁定 MUST 来自 work 路由，流程层 MUST NOT 定义或改写它们。站点判据在派发前定形；求值 `unknown` MUST NOT 折算成 `pass`；未声明判据时结果 SHALL 显式为「无判据」。

#### Scenario: 站点判据由内核求值

- **WHEN** 一张卡片被派到声明了判据的站点
- **THEN** 判据按 work 路由的 kind 闭集与求值实现求值
- **AND** 完成裁定与同一份证据在 work 路由上求得的结论一致

#### Scenario: 流程层自造 kind 被拒

- **WHEN** 某流程声明引入一个 work 路由词表外的判据 kind
- **THEN** 校验拒绝并列出合法取值
- **AND** 不留下部分写入
