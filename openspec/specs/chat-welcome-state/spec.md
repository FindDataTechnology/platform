# chat-welcome-state Specification

## Purpose
The chat page's empty state — what a user sees before the first turn of a session: the greeting line, suggested prompt cards that follow the selected expert, the recent-session list, and (since intent-onboarding) the first-run questionnaire panel. It exists to get someone from "nothing typed yet" to a productive first prompt.

## Requirements

### Requirement: Welcome state renders when no turns

When the chat page has zero turns (no in-flight conversation, no loaded history), the page SHALL render a **Welcome state** instead of an empty log. The welcome state SHALL contain: a greeting line (i18n: `chat.welcome.greeting`), 4 suggested prompt cards (i18n: `chat.welcome.suggestedPrompts`), a "Recent chats" list (the last 5 sessions from the sidebar store), and a subtle footer showing the current model and agent with a link to the Models page. The welcome state SHALL also host the first-run surfaces governed by the server-reported stage (per `first-run-onboarding`): the intent questionnaire / configuration confirmation at stages `new` / `role_answered` (per `intent-onboarding`), and the first-result guidance at stage `provisioned` (per `onboarding-guidance`). At most one foreground first-run surface SHALL be visible at a time. The **team-building door card** (per `team-building-first-run`) SHALL occupy its own slot **below** the suggested prompt cards rather than above them, SHALL NOT displace any of the 4 prompt cards, SHALL NOT alter the prompt cards' follow-the-expert behavior, and SHALL NOT be visible while a configuration confirmation or the first-result guidance is visible.

#### Scenario: empty chat shows welcome

- **WHEN** the user opens the app with no active conversation
- **THEN** the page SHALL render the Welcome state
- **AND** the greeting, 4 suggested prompt cards, and recent chats list SHALL be visible
- **AND** the message-log "no messages" placeholder SHALL NOT be rendered

#### Scenario: door card does not consume a prompt slot

- **WHEN** the welcome state renders with the door card present
- **THEN** the door card SHALL render below the 4 suggested prompt cards
- **AND** exactly 4 suggested prompt cards SHALL still render
- **AND** each of them SHALL still prefill the composer per its own contract

#### Scenario: clicking a suggested prompt fills the composer

- **WHEN** the user clicks one of the 4 suggested prompt cards
- **THEN** the composer input SHALL be filled with the card's prompt text
- **AND** the composer SHALL receive focus

#### Scenario: prompts follow a pack expert

- **WHEN** the user selects an agent whose pack id has prompt content in the client content module
- **THEN** the welcome state SHALL render that pack's four prompt cards in place of the default set

#### Scenario: prompts fall back for focused roles without pack content

- **WHEN** the user selects a custom preset or a focused role whose pack id has no prompt content
- **THEN** the welcome state SHALL render the focused-mode generic four-card set

#### Scenario: questionnaire panel on first entry only

- **WHEN** the welcome state renders for a user whose stage is `new` and the deployment has a recipe-ready role
- **THEN** the questionnaire panel SHALL appear and no other foreground first-run surface SHALL be visible
- **AND** the greeting, prompt cards, recent chats, and footer SHALL render as usual

#### Scenario: no questionnaire after answering or skipping

- **WHEN** the welcome state renders for a user whose stage is `provisioned` or `done`
- **THEN** no questionnaire panel SHALL be present
- **AND** at stage `role_answered` (answers recorded, not yet activated) the panel re-opens pre-filled per `intent-onboarding`, since the confirmation list is not persisted

#### Scenario: one foreground surface at a time

- **WHEN** the welcome state renders at any stage
- **THEN** at most one of {questionnaire, configuration confirmation, first-result guidance} SHALL be visible

### Requirement: Recent chats shows last 5 sessions
The Welcome state's "Recent chats" list SHALL show the most-recent 5 sessions from the store (sorted by `updatedAt` desc). Each row SHALL show the session title (or "Untitled") and a relative timestamp ("3h ago", "yesterday"). Clicking a row SHALL switch to that session (load it via the existing session-switch WS path). If there are no sessions, the list SHALL be hidden (and a "no recent chats" hint is not shown — the welcome still works).

#### Scenario: recent chats populated
- **WHEN** the Welcome state renders and the session store has entries
- **THEN** the list SHALL show up to 5 sessions ordered by updatedAt descending
- **AND** clicking a row SHALL switch the active session

### Requirement: Greeting is i18n-aware
The greeting text SHALL be resolved from the active locale. Changing the language SHALL update the greeting live (no reload).

#### Scenario: greeting follows locale
- **WHEN** the user changes the language from en to zh-CN
- **THEN** the greeting SHALL update to the Simplified-Chinese value without a page reload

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
