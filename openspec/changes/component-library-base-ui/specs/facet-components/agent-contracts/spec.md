# facet-components/agent-contracts Specification

## ADDED Requirements

### Requirement: 契约版本与包版本同步
`capability-index.json`、各组件 schema 的 `version`、agent guide 与 `skills/facet-components/SKILL.md` 的 `metadata.version` SHALL 等于 `package.json` 的 `version`；任一缺项或不一致 MUST 使 `npm --prefix packages/facet-components run contracts` 或 `verify-schema-version` 非零退出。

#### Scenario: 版本一致
- **WHEN** 运行 `npm --prefix packages/facet-components run verify-schema-version`
- **THEN** 退出 0 且所有契约版本等于 `package.json` 版本

#### Scenario: 负例：缺一个组件的 guide
- **WHEN** 删除 `docs/for-agents/data-table.md` 后重跑 contracts
- **THEN** 非零退出并点名缺失 guide