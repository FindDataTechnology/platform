# facet-components/agent-contracts Specification

## Purpose
Provides machine-readable JSON Schemas and human-readable agent guides for every paradigm component, so any AI agent (Claude, Cursor, tide worker, etc.) can read the contracts and generate correct configurations without guessing or hallucinating APIs.

## Requirements

### Requirement: JSON Schema for every paradigm component
The package SHALL ship a `schemas/` directory containing one `.schema.json` file per paradigm component: `data-table.schema.json`, `master-detail.schema.json`, `form-dialog.schema.json`, `filter-bar.schema.json`, `dashboard-grid.schema.json`, `ui-states.schema.json`, `data-hooks.schema.json`; each schema SHALL be JSON Schema 2020-12 compliant with `$id`, `title`, `description`, `type: "object"`, `properties`, `required`, `additionalProperties: false`.

#### Scenario: Schema validates a DataTable configuration
- **WHEN** agent validates config against `data-table.schema.json`
- **THEN** valid config passes; missing required `columns` fails with error at `$.columns`

### Requirement: Schema composition via $ref
Common sub-schemas (column, action, filter, field, KPI, widget definitions) SHALL be defined in `schemas/definitions.json` and referenced via `$ref` in component schemas.

#### Scenario: Column definition reused across schemas
- **WHEN** `data-table.schema.json` and `master-detail.schema.json` both reference `#/$defs/column`
- **THEN** changing column definition in `definitions.json` updates both schemas

### Requirement: Agent guide markdown per component
The package SHALL ship `docs/for-agents/` with one `.md` per paradigm component: `data-table.md`, `master-detail.md`, `form-dialog.md`, `filter-bar.md`, `dashboard-grid.md`, `ui-states.md`, `data-hooks.md`.

#### Scenario: Guide files exist for all components
- **WHEN** package is built
- **THEN** `docs/for-agents/` contains 7 `.md` files matching component list

### Requirement: Guide structure completeness
Each agent guide SHALL include: Purpose, When to use, When NOT to use, Minimal config example, Full config example, Common patterns (3-5), Hard constraints, Accessibility notes, Theming variables.

#### Scenario: Guide has all required sections
- **WHEN** guide is linted for structure
- **THEN** all 9 sections present; missing section fails validation

### Requirement: Capability index for agent discovery
The package SHALL ship `schemas/capability-index.json` listing all paradigm components with `id`, `name`, `description`, `schemaPath`, `guidePath`, `version`.

#### Scenario: Agent discovers available components
- **WHEN** agent fetches `capability-index.json`
- **THEN** gets array of 7 components with paths; can load schemas/guides on demand

### Requirement: Versioned schemas with breaking change detection
Each schema SHALL have `version` (semver); `capability-index.json` tracks versions; publish script SHALL detect breaking schema changes; breaking changes require major version bump.

#### Scenario: Breaking schema change blocked at publish
- **WHEN** developer removes required field from `data-table.schema.json`
- **THEN** publish script detects breaking change; requires version bump to 2.0.0

### Requirement: Example configs in schemas
Each component's schema SHALL include `examples` array with at least 3 valid configs (minimal, typical, full); guides reference these examples.

#### Scenario: Agent uses example as template
- **WHEN** agent loads `data-table.schema.json`, sees `examples[0]` (minimal list)
- **THEN** agent copies example, replaces endpoint/columns, gets working config

### Requirement: Machine-readable capability matrix
Each agent guide SHALL include a structured `capabilities` section (YAML frontmatter or JSON block) listing `can`, `cannot`, `constraints` arrays for automated parsing.

#### Scenario: Automated check rejects invalid agent config
- **WHEN** agent generates config with `column.render: "jsx"` (unsupported)
- **THEN** capability matrix shows `cannot: ["inline render functions — use string keys only"]`; linter flags it

### Requirement: 契约版本与包版本同步
`capability-index.json`、各组件 schema 的 `version`、agent guide 与 `skills/facet-components/SKILL.md` 的 `metadata.version` SHALL 等于 `package.json` 的 `version`；任一缺项或不一致 MUST 使 `npm --prefix packages/facet-components run contracts` 或 `verify-schema-version` 非零退出。

#### Scenario: 版本一致
- **WHEN** 运行 `npm --prefix packages/facet-components run verify-schema-version`
- **THEN** 退出 0 且所有契约版本等于 `package.json` 版本

#### Scenario: 负例：缺一个组件的 guide
- **WHEN** 删除 `docs/for-agents/data-table.md` 后重跑 contracts
- **THEN** 非零退出并点名缺失 guide
