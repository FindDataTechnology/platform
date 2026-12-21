## ADDED Requirements

### Requirement: Corrective addendum on opening_only continuation

When the convergence classifier returns `not_converged` with reason `opening_only_no_deliverable`, the continuation prompt for the next round MUST include a corrective addendum that names the previous round as opening-only (no file deliverable), lists the whitelisted files, and states the minimum deliverable for this round.

#### Scenario: opening_only triggers corrective addendum

- **GIVEN** a task card with `deliverable: "required"` and `fileWhitelist: ["lib/a.js"]`
- **AND** the previous round's convergence verdict is `not_converged` with reason `opening_only_no_deliverable`
- **WHEN** `buildTideContinuePrompt` is called for the next round
- **THEN** the prompt contains text explaining the previous round produced no file deliverable
- **AND** the prompt lists the whitelisted files
- **AND** the prompt states that at least one file must be written this round

#### Scenario: ended_prematurely does not trigger opening-only addendum

- **GIVEN** a task card with `deliverable: "required"`
- **AND** the previous round's convergence verdict is `not_converged` with reason `ended_prematurely`
- **WHEN** `buildTideContinuePrompt` is called for the next round
- **THEN** the prompt does NOT contain the opening-only corrective addendum
- **AND** the existing "progress incomplete" line is sufficient

#### Scenario: opening_only with deliverable none references conclusions

- **GIVEN** a task card with `deliverable: "none"`
- **AND** the previous round's convergence verdict is `not_converged` with reason `opening_only_no_deliverable`
- **WHEN** `buildTideContinuePrompt` is called for the next round
- **THEN** the corrective addendum still names the opening-only pattern
- **AND** the minimum deliverable references "conclusions and evidence" (not file writes)