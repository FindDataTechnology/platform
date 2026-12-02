# Spec Delta — chat-welcome-state (MODIFIED)

## MODIFIED Requirements

### Requirement: Welcome state hosts the first-run observation card
In the `first-run` stages the welcome state SHALL host a first-run observation card (per `first-run-steward`) in its own slot without displacing existing elements: it MUST NOT change the 4 suggested prompt cards' count or follow-the-expert behavior, and it MUST NOT hide the team-building door (per `team-building-first-run`) where the door is the surface that renders. The card SHALL carry the start-here forks itself (team / expert / just talk), so when it is present the build door MUST NOT ALSO render — the same three choices twice is noise, not redundancy. When the card is absent (a stage it does not cover, or its data endpoint is unreachable) the build door SHALL render in its established position, so the start-here entry never disappears. The card SHALL render honest states — generating, read-failure-with-retry, or no-observation-yet — and MUST NOT show placeholder content as if computed. The card's start forks SHALL NOT depend on the observation having loaded. Once dismissed (after a start choice or close), the welcome state MUST be item-for-item as before the card was added.

#### Scenario: coexists with prompts and door
- **WHEN** a first-run user opens the welcome state and the observation card is ready
- **THEN** the card and the 4 suggested prompt cards and the start-here forks (in the card) are all visible without overlap and without changing each other's behavior, and no second copy of the forks (the build door) renders

#### Scenario: the door is the fallback
- **WHEN** the observation card does not render (its stage does not cover the surface, or the read endpoint is unreachable)
- **THEN** the build door renders in its established position below the prompts

#### Scenario: honest generating / failure states
- **WHEN** the card is generating or its data read fails
- **THEN** it shows "generating" or "read failed + retry" respectively, never a fake observation
- **AND** the start forks remain clickable and behave exactly as in the ready state

#### Scenario: dismissed returns to baseline
- **WHEN** the user dismisses the card or completes a start choice
- **THEN** the welcome state is item-for-item as before, with no unapproved install or switch

#### Scenario: not shown outside first run
- **WHEN** the user has advanced past the first-run stage and reopens chat
- **THEN** the observation card does not appear as the foreground first-run surface
