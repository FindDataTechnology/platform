# Spec Delta

## ADDED Requirements

### Requirement: The entry page's first screen states what it is and who it serves

The entry view (`#/`) SHALL, within its first screen (the content visible at 1280x800 and at 390x844 without scrolling), state in plain language what this marketplace is and who it serves. It SHALL NOT open with an internal mechanism term as its headline, lead, or primary action.

#### Scenario: first screen answers what and who

- **WHEN** a first-time visitor opens the facet domain at 1280x800
- **THEN** before scrolling they can name what the site is and who it is for

#### Scenario: no bare mechanism term opens the page

- **WHEN** the first screen renders in any of the five locales
- **THEN** its headline, lead, and primary action contain no internal mechanism term used without a plain-language explanation

### Requirement: The entry page's first screen carries one session-aware primary action

The entry view (`#/`) SHALL present exactly one primary action on its first screen. The action SHALL follow the confirmed session state: an anonymous visitor is led into browsing (catalog or market); a signed-in visitor is offered the studio, consistent with the existing signed-in entry requirement.

#### Scenario: the primary action follows the session

- **WHEN** the first screen renders for an anonymous visitor and again for a signed-in visitor
- **THEN** the anonymous primary action leads into browsing, and the signed-in primary action offers the studio

#### Scenario: the action does not flash before identity is known

- **WHEN** the identity probe has not yet answered
- **THEN** no primary action that depends on the session is rendered until it resolves

### Requirement: Narrative copy introduces mechanism terms in plain words

Where the entry or docs narrative uses an internal mechanism term (for example species, supply mechanism, cell isolation, orchestration edge, acceptance assertion, version snapshot), the view SHALL first state that term's plain-language meaning before or where it is used. An internal mechanism term SHALL NOT be the only thing a reader meets at the top of a section.

#### Scenario: a mechanism term arrives with its meaning

- **WHEN** a section of the entry or docs view uses an internal mechanism term
- **THEN** the same view states in plain words what it means before the reader must act on it

#### Scenario: no unexplained term-only heading

- **WHEN** the entry or docs view renders a section heading
- **THEN** the heading is a plain-language phrase, and any mechanism term appears inside explained body copy

### Requirement: The entry page separates the human track from the machine track

The entry view SHALL place machine-facing reading aids (the site index, the structured catalog, the A2A service endpoint) inside a region explicitly labeled as being for machines or AI readers. That region SHALL be visually distinct from the human narrative and SHALL NOT occupy the first screen.

#### Scenario: machine aids sit in a labeled region

- **WHEN** a visitor scrolls the entry view
- **THEN** the machine-facing reading aids appear together under an explicit machine-reader label, separate from the human narrative

#### Scenario: the first screen stays human

- **WHEN** the first screen renders
- **THEN** no machine-facing reading aid (site index, structured catalog, A2A endpoint) appears within it

### Requirement: The entry page's human install path agrees with the docs' first citizen

The entry view's narrative for how a human obtains a material SHALL present 壹座 one-click subscribe-and-install (no command line) as the primary human path, and the editor CLI as the developer path. This ordering MUST agree with the install section of `#/docs`, which leads with 壹座.

#### Scenario: 壹座 leads the human obtain story

- **WHEN** the entry view explains how a person obtains and uses a material
- **THEN** 壹座 one-click install (no command line) is presented as the primary human path, ahead of the editor CLI

#### Scenario: entry and docs agree on the order

- **WHEN** the entry view's human obtain path and the docs install section are compared
- **THEN** both lead with 壹座, and neither presents the command line as the only human path

### Requirement: The entry page carries a static start-here sequence

The entry view SHALL carry an ordered start-here sequence of at most four steps, each step linking to the destination where that step is performed (for example: browse the catalog, open a material, use it in 壹座, sign in to create). The sequence SHALL be fully static — no first-run local state, no live fetch — and SHALL NOT violate the entry view's existing static-narrative and bounded-height constraints.

#### Scenario: an anonymous visitor sees an ordered start

- **WHEN** an anonymous visitor reads the entry view
- **THEN** an ordered start-here sequence of at most four steps is present, and each step is an activatable link to its destination

#### Scenario: the sequence stays static

- **WHEN** the catalog and market APIs are unreachable
- **THEN** the start-here sequence renders identically with no loading or error state

#### Scenario: signing in is named, not silently required

- **WHEN** a step's destination needs a session (such as creating a pack)
- **THEN** the step says that signing in enables it, and the other steps remain reachable anonymously

### Requirement: Empty states offer an actionable next step

Every facet-shell async view's empty state (the creator console, the signed-in teams view, and each catalog species) SHALL offer an activatable link to the place where the next action happens, in addition to any explanatory sentence. An empty state MUST NOT consist solely of a passive "nothing here" message. The error-state contract (failure named plus retry) SHALL remain unchanged.

#### Scenario: an empty creator console points to the studio

- **WHEN** a signed-in viewer with no published packs opens the creator console
- **THEN** the empty state offers an activatable link into the studio, not only a "no packs" sentence

#### Scenario: an empty teams view points to team templates

- **WHEN** a signed-in viewer with no teams opens the teams view
- **THEN** the empty state offers an activatable link to team templates in the market or catalog

#### Scenario: an empty catalog species offers a route

- **WHEN** a catalog species has no visible entries for the viewer
- **THEN** the empty state offers an activatable link to where that species is obtained or browsed further

#### Scenario: errors keep their retry

- **WHEN** any of these views fails to load
- **THEN** it names the failure and offers a retry, unchanged from the existing state contract

### Requirement: The catalog names what each species is for

The catalog SHALL state, for the selected species, one plain-language sentence of what that species is and what the reader can do with it, visible before the entry list. This copy SHALL come from i18n keys in all five locales and SHALL NOT claim counts.

#### Scenario: the species explains itself

- **WHEN** a visitor selects a species tab in the catalog
- **THEN** a plain-language sentence naming what that species is and what the reader can do with it renders before the list

#### Scenario: no counts in the explanation

- **WHEN** the species explanation renders
- **THEN** it carries no server, tool, or pack counts
