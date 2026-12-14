# Spec Delta

## MODIFIED Requirements

### Requirement: Welcome-embedded role questionnaire

For a user whose first-run stage is `new` (per `first-run-onboarding`) and whose deployment has at least one recipe-ready role, the chat welcome state SHALL present the onboarding panel as that stage's single foreground surface, above the suggested prompts: business-role cards (1 to 3 selectable, offering only roles whose recipes are ready), an optional free-text note ("想用它办什么"), and a skip control. Selecting roles and submitting SHALL record the intent profile, assign the user's primary role (first selection) and secondary roles (further selections), and advance the stage to `role_answered` (showing the configuration confirmation). Activating the configuration SHALL advance the stage to `provisioned`. Skipping SHALL mark the profile skipped without recording roles and advance the stage to `provisioned`. The panel SHALL NOT block chat: the composer remains usable while the panel is visible, and the panel SHALL NOT reappear once the stage has advanced to `provisioned` or `done` (re-entry only via the Settings general section, which returns the stage to `new`). While the stage is `role_answered` (answers recorded, activation not yet run) the confirmation list is not persisted, so a reload SHALL re-open the panel at the questionnaire pre-filled from the stored answer — the user finishes by re-submitting and activating, never by silently losing the pending activation. When the deployment has no recipe-ready role, no panel SHALL render and the stage SHALL advance as if skipped.

#### Scenario: first entry shows the questionnaire

- **WHEN** a user at stage `new` on a deployment with ready roles opens the chat welcome state
- **THEN** the onboarding panel renders above the suggested prompts with recipe-ready role cards, the optional note field, and a skip control
- **AND** the composer is usable
- **AND** no other foreground onboarding surface (configuration confirmation or first-result guidance) is visible

#### Scenario: reload while awaiting activation re-opens the pre-filled questionnaire

- **WHEN** a user at stage `role_answered` reloads the page
- **THEN** the panel re-opens with the stored roles preselected and the stored note filled
- **AND** re-submitting shows the confirmation list again, so the pending activation is never silently dropped

#### Scenario: questionnaire lists only recipe-ready roles

- **WHEN** the panel renders on a deployment where only `legal`, `stock`, and `economic` have ready recipes
- **THEN** exactly those three role cards appear; `financial`, `screenplay`, `paper` do not

#### Scenario: submitting advances to the confirmation

- **WHEN** the user selects a role and submits
- **THEN** the stage becomes `role_answered` and the configuration confirmation list is the visible surface
- **AND** activating it advances the stage to `provisioned`

#### Scenario: skipping does not guess

- **WHEN** the user skips the questionnaire
- **THEN** the profile is marked skipped with no roles recorded
- **AND** the stage advances to `provisioned` (the first-result guidance may appear once, dismissible)
- **AND** the panel does not reappear on later welcome states
- **AND** the user's roles resolve per `role-system` defaults (unchanged)

### Requirement: Intent profile storage and deployment preset

The intent profile (selected roles, optional note, skipped mark, timestamps, and the first-run stage) SHALL persist per user in the user's own cell store, following the login identity across devices. The stage field SHALL be the single source of truth for which first-run surface the client renders (per `first-run-onboarding`). A legacy "dismissed the old tour" marker MAY suppress onboarding surfaces entirely, but it SHALL only ever yield the suppressed/`done` outcome and MUST NOT be used to infer any other stage. A deployment SHALL be able to preset a default profile via environment (roles and note); a stored user answer SHALL win over the preset, and the preset SHALL win over empty. A skipped-or-answered user SHALL never be auto-reprompted.

#### Scenario: deployment preset applies to newcomers

- **WHEN** the deployment presets default roles `[legal]` and a new user with an empty profile loads the welcome state
- **THEN** the questionnaire is preselected/skipped per the preset semantics (the user is not asked what the customer already answered for), and the user's roles resolve with primary `legal`

#### Scenario: re-answer wins over preset

- **WHEN** the user re-opens the questionnaire and submits `stock`
- **THEN** the stored answer wins and the primary role becomes `stock`

#### Scenario: client reads stage, not local markers

- **WHEN** the client renders the welcome state
- **THEN** it selects the onboarding surface solely from the server-reported stage
- **AND** a stale or absent local tour marker SHALL NOT change which stage renders (a "dismissed" marker may only hide the surfaces entirely, yielding `done`)
