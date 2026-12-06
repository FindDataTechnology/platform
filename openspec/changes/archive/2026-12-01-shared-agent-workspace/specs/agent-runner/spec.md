# Spec Delta: agent-runner

## ADDED Requirements

### Requirement: Members may join one shared workspace

A deployed role's descriptor MAY declare its data workspace as **shared** rather than private. When a role declares a shared workspace, the runner SHALL place every member assigned to that workspace on the same authoritative workspace directory (openspec: shared-agent-workspace), instead of an isolated per-role home. Members that do not declare a shared workspace SHALL keep their existing private runtime home behavior unchanged.

#### Scenario: Two members on one shared workspace see the same files

- **WHEN** two members of a deployment declare the same shared workspace and one member writes a file
- **THEN** the other member reads that file from the same authoritative directory

#### Scenario: No declaration keeps private homes

- **WHEN** a role does not declare a shared workspace
- **THEN** its runtime home and sandbox writable root are indistinguishable from deployments predating this capability

### Requirement: Shared-workspace writes are gated by a claim the runner holds on the member's behalf

For a member on a shared workspace, the runner SHALL take a claim (openspec: shared-agent-workspace) for the unit the member acts on, and refresh its heartbeat for the duration of the member's work; it SHALL release the claim when the work ends. A write into the shared workspace SHALL occur only while the acting member holds the claim. If the claim cannot be acquired (held and not expired), the runner SHALL report that condition and MUST NOT perform the gated write.

#### Scenario: Conflicting claim is refused, not overwritten

- **WHEN** one member holds the claim on a unit and another member tries to act on the same unit
- **THEN** the second member's gated write does not proceed, and the condition is reported rather than silently overwriting

#### Scenario: A crashed member frees the unit

- **WHEN** a member holding a claim crashes and stops its heartbeat past the lease
- **THEN** the runner or another member can claim the unit and continue

#### Scenario: Releasing on completion

- **WHEN** a member's work on a unit completes normally
- **THEN** the runner releases the claim and the unit becomes immediately claimable by others

## ADDED Requirements

### Requirement: Shared-workspace quota posture is unchanged

A shared workspace SHALL remain subject to the existing data-workspace quota guardrail: growth past the declared quota is reported (meter line + fleet event) and SHALL NOT delete shared-workspace data or block turns.

#### Scenario: Shared workspace over quota

- **WHEN** a shared workspace grows past its declared quota
- **THEN** the runner reports the breach and continues, neither deleting data nor blocking turns