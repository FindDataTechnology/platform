# Spec Delta

## ADDED Requirements

### Requirement: Concept id rename rewrites the bundle

Renaming a concept SHALL move its file to the new path and rewrite every concept link that targets the old id, preserving link text, anchors, external targets, and image links. A rename whose target already exists MUST be refused. The operation SHALL be atomic from the reader's perspective: after it completes, no concept links to the old id unless the old-id stub was requested.

#### Scenario: Inbound links follow the rename

- **WHEN** concept A is renamed to B and concept C linked to A
- **THEN** C's link points to B after the rename and B's backlinks include C

#### Scenario: Collision is refused

- **WHEN** a rename target already exists
- **THEN** the operation is refused with a specific error and no file is moved

#### Scenario: Optional deprecated stub

- **WHEN** the caller asks to keep a stub at the old id
- **THEN** the old path holds a `status: deprecated` concept with `superseded_by` pointing at the new id

### Requirement: index.md is a generated reserved map

`index.md` SHALL be reserved and SHALL be generated from the bundle rather than hand-edited as a source of truth. Generation SHALL produce a deterministic progressive-disclosure map grouped by space and type, and regeneration SHALL replace prior generated content. Author-authored maps SHALL live in non-reserved concept files.

#### Scenario: Generated map is not a concept

- **WHEN** the bundle is indexed
- **THEN** `index.md` is excluded from concept listings and does not create a page

#### Scenario: Deterministic output

- **WHEN** the map is generated twice over an unchanged bundle
- **THEN** the two outputs are byte-identical
