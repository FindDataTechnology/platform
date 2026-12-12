# Spec Delta

## MODIFIED Requirements

### Requirement: 信封不内嵌执行者地址

Run Card MUST NOT 内嵌会话 id、平台内部句柄或执行者地址。流程归属与执行历史 MAY 作为不解释的透传块携带，但其语义 MUST 只由 work 路由解释——`task-flow` 只是该语义在壹座的一个实现——MUST NOT 被桥接层重新判定。

#### Scenario: 不携带会话句柄

- **WHEN** 导出一张已绑定会话的卡片
- **THEN** 导出的信封不含会话 id
- **AND** 导入后原会话仍由 work 路由的归属语义解析（经 `task-flow` 实现），不由桥接层推断

### Requirement: 判据词表只有一份

桥接层 MUST NOT 定义新的判据语义或求值实现。导入时 MUST 使用 work 路由的既有校验与求值；未知 kind MUST fail closed，MUST NOT 被当作通过。

#### Scenario: 未知 kind 被拒

- **WHEN** 导入的信封含一个 work 路由词表外的 kind
- **THEN** 导入被拒绝并列出合法取值
- **AND** 不产生部分写入
