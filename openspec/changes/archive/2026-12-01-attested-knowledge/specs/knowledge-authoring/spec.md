# Spec Delta

## ADDED Requirements

### Requirement: Run and verify a computation from the workspace

For a concept of type `Attested Computation`, the workspace SHALL show its runtime, computation id, and parameter inputs, and SHALL offer a run action that returns the result together with the attested verdict and last computed time. A failed or unavailable run SHALL be displayed as such, never as a successful value.

#### Scenario: Run shows an attested result

- **WHEN** the user runs a valid computation with the required parameters
- **THEN** the workspace shows the result, `attested` verdict, and computed time

#### Scenario: Unavailable runtime is explained

- **WHEN** the concept names an unconfigured runtime
- **THEN** the workspace shows `runtime_unavailable` and does not present a value as attested

### Requirement: Latest verdict is visible on the page

The workspace SHALL display the latest known verdict for a computation concept on open, before the user runs it again.

#### Scenario: Prior verdict shown on open

- **WHEN** the user opens a computation concept that has a previous run
- **THEN** its latest verdict and computed time are visible without re-running
