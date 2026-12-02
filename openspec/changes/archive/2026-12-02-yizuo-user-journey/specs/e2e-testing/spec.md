# Spec Delta

## ADDED Requirements

### Requirement: Non-technical user journey probe

The project SHALL provide one repeatable end-to-end journey probe that runs against a real deployment and a real signed-in identity (never a forged whoami). The journey SHALL cover, in order: installing a pack, completing a first chat turn, saving the session as a personal solution, and reusing or sharing that solution. The probe SHALL stop at the first blocking step.

#### Scenario: Journey baseline is produced

- **WHEN** the probe runs against the live deployment with the configured real identity
- **THEN** it completes the four steps or stops at the first blocking step, and writes a report for that run

#### Scenario: Real identity is used

- **WHEN** the probe asserts who the signed-in user is
- **THEN** the identity comes from the live session, and the probe refuses to substitute a fabricated identity

#### Scenario: Failure is not skipped

- **WHEN** a step times out or errors
- **THEN** the probe records the failure and stops that run; it MUST NOT mark the step passed or silently skip it

### Requirement: Journey steps are measured and reported

For each step the probe SHALL record the number of operator actions, elapsed wait, visible errors, whether a human explanation was required, and whether the step blocked the journey. It SHALL emit a machine-readable report plus captured evidence, and SHALL name the first blocking step.

#### Scenario: Blocking step is identified with evidence

- **WHEN** the user cannot proceed at a step without manual explanation or an unrecoverable visible error
- **THEN** the report names that step as the first blocker and includes the captured page state (screenshot or DOM excerpt) that justifies the verdict

#### Scenario: Every step carries measurements

- **WHEN** a run completes or stops
- **THEN** each attempted step has actions, wait, errors, and explanation-needed fields in the machine-readable report; no attempted step is left unmeasured

