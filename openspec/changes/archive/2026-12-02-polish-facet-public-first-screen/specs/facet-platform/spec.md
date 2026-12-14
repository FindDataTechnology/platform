## ADDED Requirements

### Requirement: The intro hero leads with browsing

The facet intro view SHALL make browsing the materials its primary first action, matching the first step of its "从这里开始" sequence. The creator studio entry SHALL remain reachable from the hero but SHALL NOT be the hero's primary call to action. Both entries SHALL be understandable to an anonymous visitor and SHALL resolve their labels from locale keys in all five locales.

#### Scenario: hero action agrees with the starting sequence

- **WHEN** the intro view renders in any of the five locales
- **THEN** the hero's primary call to action leads to the browsing view named in step 1 of "从这里开始", and the creator studio is a secondary entry

#### Scenario: the primary action works without an account

- **WHEN** an anonymous visitor activates the hero's primary call to action
- **THEN** the visitor lands on the browsing view without a login gate or a redirect to a signed-in-only surface

#### Scenario: creation remains discoverable

- **WHEN** the intro view renders
- **THEN** the creator studio entry remains visible and its label states that it is a creation action, distinct from the browsing action
