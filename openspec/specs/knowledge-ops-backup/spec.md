# knowledge-ops-backup Specification

## Purpose
TBD - created by archiving change knowledge-authoring-ops. Update Purpose after archive.

## Requirements

### Requirement: Knowledge metrics endpoint

The system SHALL expose `GET /api/knowledge/metrics` returning counts derived from the bundle read model and its ledgers: total/own/shared pages, pages by trust tier, pages by status, reviewed/unreviewed counts, review latency, search usage and citation rate, and failed attestations. The endpoint SHALL degrade honestly rather than fabricate zeroes when a source is unavailable.

#### Scenario: Seeded bundle produces exact counts

- **WHEN** the store has three own concepts and one shared concept
- **THEN** the metrics report `total: 4`, `own: 3`, `shared: 1` and tally trust and status over all four

#### Scenario: Review latency uses current verification

- **WHEN** a concept has `generated.at` and a later current human verification
- **THEN** its latency is included in the average and median rather than counting an invalidated verification

### Requirement: Search usage and citation rate

The system SHALL record each real library search with its query and concept-hit count, SHALL cap the ledger, and SHALL report total searches, searches with at least one concept hit, and their ratio as the citation rate. The metric SHALL NOT be written by the evaluation harness.

#### Scenario: Citation rate is the concept-hit share

- **WHEN** two searches are recorded, one with zero concept hits and one with two
- **THEN** the metrics report `total: 2`, `withConceptHits: 1`, and `citationRate: 0.5`

#### Scenario: No searches yet

- **WHEN** the ledger is empty
- **THEN** the citation rate is `null`, not `0`, so "no usage" is distinguishable from "usage with no citations"

### Requirement: Scheduled bundle backup with restore drill

The system SHALL provide a runnable backup command that exports the bundle, imports it into a scratch directory, verifies the restored concept count matches the source, writes the archive and a manifest, and verifies the written archive's SHA-256. A failed drill SHALL exit non-zero and SHALL NOT report a usable backup.

#### Scenario: Backup round-trips

- **WHEN** the command runs over a bundle with two concepts
- **THEN** the manifest records two concepts, the restored scratch bundle contains two concepts, and the archive checksum matches the written file

#### Scenario: Missing bundle fails

- **WHEN** the configured bundle directory does not exist
- **THEN** the command exits non-zero and writes no backup

### Requirement: Offsite backup scheduling

The deployment SHALL run the backup command on a schedule and upload the archive plus manifest to object storage. Until that wiring exists, the system SHALL describe the backup as local-only rather than implying offsite protection.

#### Scenario: Local-only is stated honestly

- **WHEN** no object-storage upload is configured
- **THEN** documentation and operator output do not claim an offsite backup exists
