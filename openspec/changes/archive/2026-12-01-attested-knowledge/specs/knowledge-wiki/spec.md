# Spec Delta

## ADDED Requirements

### Requirement: Attested Computation is a recognized type

`Attested Computation` SHALL be part of the house type set. A concept of this type SHALL expose `runtime`, optional `parameters`, and a `computation` id in its read model, and SHALL carry the latest attestation verdict.

#### Scenario: Read model exposes computation fields

- **WHEN** a client reads an `Attested Computation` concept
- **THEN** the response includes its runtime, parameters, computation id, and latest verdict

### Requirement: Value pages link to their computation

A page that presents a computed value SHOULD link to the `Attested Computation` concept that sanctions it. A link to a missing computation id SHALL be an unresolved-link warning rather than a hidden failure.

#### Scenario: Missing computation is warned

- **WHEN** a page links to a computation concept that does not exist
- **THEN** lint reports an unresolved-link warning naming the target
