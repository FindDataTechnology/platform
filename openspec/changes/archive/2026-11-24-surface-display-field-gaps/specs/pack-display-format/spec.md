# Spec Delta — pack-display-format

## ADDED Requirements

### Requirement: 显示字段的缺口必须可对账

The system SHALL expose a reconciliation reporting, for every stored pack's latest version, which optional display fields (`identity`, `promise`, `audience`, `outcomes`, `examples`, `domain`) are absent.

A field SHALL count as absent when the manifest omits it. A fallback rendering SHALL NOT count as coverage.

The reconciliation SHALL NOT share a denominator with the locale-coverage board.

#### Scenario: A pack with no promise is reported
- **WHEN** a pack's latest manifest carries `description` but no `promise`
- **THEN** the reconciliation reports `promise` as absent for that pack, regardless of the card's fallback rendering

#### Scenario: A fully declared pack reports no gap
- **WHEN** a pack declares every one of the six display fields
- **THEN** the reconciliation reports no absent field for it

#### Scenario: The two reconciliations do not merge
- **WHEN** a pack declares `promise` but has not translated it into the secondary locale
- **THEN** the display-field reconciliation reports no gap and the locale-coverage board reports the translation gap

### Requirement: 缺口可按字段过滤且可定位到编辑面

The operations surface SHALL let an operator filter by a single absent field and sort by gap count, and each row SHALL reach the pack's own editing surface.

The surface SHALL NOT author or prefill display-field content on the operator's behalf: these fields are the author's statement about their own product, and a generated promise would be a fabricated claim about a pack the operator may not even understand.

#### Scenario: Filter by one field
- **WHEN** an operator selects `promise` in the gap view
- **THEN** only packs whose latest version declares no promise are listed, with the count of packs shown

#### Scenario: Every row reaches the editor
- **WHEN** an operator opens a row from the gap view
- **THEN** the pack's editing surface opens for that pack, with no display-field text pre-filled
