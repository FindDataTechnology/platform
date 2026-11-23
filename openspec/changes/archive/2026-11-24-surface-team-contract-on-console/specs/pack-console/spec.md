# Spec Delta — pack-console

## ADDED Requirements

### Requirement: 控制台 view model 并列携带「声明契约」

When a team's pack declares `acceptance[]` or `monitoring`, the console response SHALL carry them in a separate `contract` field beside the reading `blocks`, from the same installed manifest.

`contract` SHALL NOT be a console block: blocks read runtime state, while these two are a declaration frozen at publish time.

A team declaring neither SHALL get no `contract` field and no contract region.

#### Scenario: A declared contract is carried beside the readings
- **WHEN** a team's source pack declares both `acceptance[]` and `monitoring`
- **THEN** the console response carries a `contract` object with both, and the reading blocks are unchanged

#### Scenario: No declaration, no region
- **WHEN** a team's source pack declares neither `acceptance[]` nor `monitoring`
- **THEN** the response carries no `contract` field and the console renders no contract region

### Requirement: 契约区在两个宿主上同形，且与市场详情页同读法

The contract region SHALL render identically in both console hosts (the 壹座 fleets page and the facet share page), and SHALL present acceptance and monitoring the same way the market detail page presents them — the same assertion-kind vocabulary, the same severity vocabulary, the same ordering.

One declaration SHALL NOT acquire two readings across two pages of the same product.

#### Scenario: Same declaration, same reading
- **WHEN** a pack's `acceptance[]` is rendered on the market detail page and in a team's console
- **THEN** both name each assertion's kind and target with the same words

#### Scenario: Both hosts agree
- **WHEN** the same team's console is opened on the 壹座 page and on the facet share page
- **THEN** the contract region carries the same entries in the same order

### Requirement: 契约区的 share 面在服务端裁剪

For `surface=share`, the response SHALL omit the internal notification channel (`monitoring.notify`) and any `llm-judged` assertion's rubric text. Assertion kinds and targets, the anomaly criteria, the escalation threshold, and the default severity SHALL remain readable.

Tailoring SHALL happen on the server, so a later client cannot render what the response never carried.

#### Scenario: The share surface drops the internal channel
- **WHEN** a team's console is read with `surface=share` and its pack declares `monitoring.notify`
- **THEN** the response carries the criteria, threshold and severity, and carries no `notify` value

#### Scenario: Rubric text never reaches a public surface
- **WHEN** a pack declares an `llm-judged` assertion with a rubric
- **THEN** the console contract reports the assertion's kind and target, and no rubric text on either surface
