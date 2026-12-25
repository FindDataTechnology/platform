# facet-platform delta

## ADDED Requirements

### Requirement: the identity provider runs inside the cheap fleet

Logto and its Postgres SHALL run in the cheap k3s cluster (fd-prod namespace), with the auth domain served through an in-cluster upstream — never through a cross-host mesh hop to a single overloaded machine.

#### Scenario: auth domain survives a heavy node
- **WHEN** any single non-cluster host is under disk or memory pressure
- **THEN** auth.finddatatech.cloud discovery still answers 200 from the cluster

#### Scenario: rollback to the old container
- **WHEN** the migration is rolled back (edge upstream back to the xinru container)
- **THEN** discovery answers 200 within 5 minutes with no data loss
