## ADDED Requirements

### Requirement: A snapshot skip switch must bind, and a skipped guard must say so

Every `SNAPSHOT_SKIP_*` switch that a caller sets (a workflow `env:` block, or a
`spawnSync(… env: {…})` in a script) SHALL be a name `scripts/make-public-snapshot.mjs`
actually reads. When a guard is skipped, the exporter SHALL print one line that names the
switch or flag responsible and what was therefore not checked; a skipped guard MUST NOT be
indistinguishable from a guard that passed.

A binding guard (`scripts/test-snapshot-skip-knobs.mjs`) SHALL compare the set of names
callers set against the set of names the exporter reads, and SHALL fail naming both sides.
It SHALL also fail when it finds no read name or fewer than two set sites: a scan that
found nothing is undetermined, not a pass.

#### Scenario: A caller sets a name the exporter does not read

- **WHEN** a workflow or a script sets `SNAPSHOT_SKIP_X` and the exporter only reads
  `SNAPSHOT_SKIP_Y`
- **THEN** the binding guard SHALL fail, printing the offending caller, the name it set,
  and the names the exporter reads

#### Scenario: The CI publish-surface gate skips the lineage guard

- **WHEN** the CI step that builds `dist-opensource/ci-check` runs on a runner with no
  cluster access
- **THEN** the lineage guard SHALL be skipped through the switch the exporter reads
- **AND** the exporter SHALL print a line naming that switch and stating that the deployed
  baseline was not compared
- **AND** the same run SHALL still perform the forbidden-pattern scan the step exists for

#### Scenario: A real cut keeps the lineage guard

- **WHEN** an operator cuts a snapshot without any `SNAPSHOT_SKIP_*` switch
- **THEN** the lineage guard SHALL run and, if the deployed baseline cannot be resolved,
  SHALL refuse the slice with exit 2
