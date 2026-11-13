## MODIFIED Requirements

### Requirement: The facade species is fed by instance truth

Facade entries in the catalog SHALL derive from deployment/instance records on the deployments face — not from pack badges or name heuristics. Only publicly shared facades SHALL be visible to anonymous identities. Live instance status reported by the serving plane SHALL be included when present and SHALL be passed through unchanged as the serving plane reported it — the catalog SHALL NOT re-word, re-derive, or collapse the reported values into a coarser vocabulary; a facade whose status is not reported SHALL render an explicit unknown status mark, never an invented value. The catalog's consumption of the serving plane's public face SHALL be shape-checked against the published contract revision: an entry that does not conform (a missing identity field, a status of an unexpected type) SHALL be dropped and counted rather than projected as a malformed row. The badge-derived facade derivation path SHALL be retired.

#### Scenario: A deployed public facade appears

- **WHEN** a pack is deployed as a publicly shared facade and the catalog refreshes
- **THEN** a facade entry appears with its deployment provenance, and the entry is visible anonymously

#### Scenario: Status missing renders unknown

- **WHEN** a facade entry's live status has not been reported by the serving plane
- **THEN** the entry carries an explicit unknown status mark rather than a defaulted healthy value

#### Scenario: A reported status is passed through unchanged

- **WHEN** the serving plane reports a facade's status as one of its declared values
- **THEN** the catalog entry carries exactly that value, and the catalog introduces no value of its own

#### Scenario: Badge-derived facades disappear

- **WHEN** a pack carries a facade or assistant badge but has no deployment record
- **THEN** no facade entry appears for it in the catalog

#### Scenario: A malformed serving-plane entry is dropped and counted

- **WHEN** the serving plane's public face returns an entry without its identity field, or with a status of an unexpected type
- **THEN** that entry is absent from the catalog response and a drop count is recorded — no row is projected with a fabricated identity or a coerced status

#### Scenario: The catalog declares which contract revision it expects

- **WHEN** a consumer or an operator asks which contract revision this catalog consumes
- **THEN** the answer is discoverable from the vendored contract file, and a revision mismatch with the serving plane's copy is reported by the cross-repo drift check
