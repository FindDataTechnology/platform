# Spec Delta

## MODIFIED Requirements

### Requirement: The desktop navigation rail is collapsible

On md+ viewports the sidebar SHALL have exactly three states: **expanded**
(240px), **icon rail** (56px), and **hidden** (zero width). The icon rail SHALL
keep every visible navigation entry as an icon carrying its localized label as
its accessible name and tooltip, plus the connection status dot and the
workbench/settings entries, and SHALL remain 56px while the pointer moves over
it — hovering SHALL NOT widen the rail or move the content column; it SHALL only
surface the hovered entry's label as a tooltip.

The hidden state SHALL reserve no column at all: the content column takes the
full remaining width. While hidden the shell SHALL offer exactly one recall
affordance, and page headers SHALL reserve the gutter it occupies so no shell
control ever covers a page title or header action. Expansion from any state
SHALL be explicit — the rail's pin control (`nav-rail-pin`), the recall
affordance, or Ctrl/Cmd+B. Ctrl/Cmd+B SHALL toggle expanded against the last
non-expanded state in both directions, and activating the recall affordance
SHALL restore the expanded rail. Every state SHALL persist across reloads per
browser, and the below-md off-canvas drawer SHALL behave exactly as before.

#### Scenario: collapse from the header toggle

- **WHEN** the user clicks the collapse toggle on a desktop viewport
- **THEN** the rail collapses to the icon rail and the content column takes the
  remaining width

#### Scenario: hide the rail entirely

- **WHEN** the rail is in a non-hidden state and the user activates its hide control
- **THEN** the rail takes no width, the navigation is unreachable inline, and
  exactly one recall affordance is offered

#### Scenario: hidden costs the content nothing

- **WHEN** the rail is hidden on a desktop viewport
- **THEN** the content column spans the whole viewport width and no gutter,
  divider, or rail placeholder is reserved

#### Scenario: recall restores the expanded rail

- **WHEN** the rail is hidden and the user activates the recall affordance
- **THEN** the rail comes back in its expanded 240px form with the same nav
  content and the same active entry

#### Scenario: page titles are never covered

- **WHEN** the rail is in any state on a desktop viewport
- **THEN** no shell control floats over the content area's header title or its
  header actions, and page headers reserve the recall control's gutter while hidden

#### Scenario: restore while collapsed

- **WHEN** the rail is at the icon state and the user activates the rail's pin control
- **THEN** the rail is restored at 240px with the same nav content

#### Scenario: collapse keeps the navigation reachable

- **WHEN** the user clicks the collapse toggle on a desktop viewport
- **THEN** the rail shrinks to an icon rail that still shows one icon per visible
  navigation entry, and the content column takes the remaining width

#### Scenario: expanding from the keyboard

- **WHEN** the rail is at the icon or hidden state and a keyboard user activates
  the pin control (or presses Ctrl/Cmd+B)
- **THEN** the rail is expanded at 240px

#### Scenario: pin while expanded

- **WHEN** the rail is at the icon state and the user activates the rail's pin control
- **THEN** the rail stays expanded at 240px regardless of pointer position

#### Scenario: hover expands without moving the content

- **WHEN** the pointer enters the icon rail without clicking
- **THEN** the rail stays 56px and the content column does not move; only the
  hovered entry's label is offered as a tooltip

#### Scenario: keyboard toggle

- **WHEN** the user presses Ctrl/Cmd+B on a desktop viewport
- **THEN** the rail toggles between the expanded form and the last non-expanded
  state, and from the hidden state it returns expanded

#### Scenario: state persists across reloads

- **WHEN** the user sets the rail to the icon or hidden state and reloads the
  page on the same browser
- **THEN** the rail loads in that same state

#### Scenario: collapse persists across reloads

- **WHEN** the user collapses the rail to the icon rail and reloads the page on
  the same browser
- **THEN** the rail loads collapsed as an icon rail

#### Scenario: narrow viewport keeps the drawer

- **WHEN** the viewport is below md
- **THEN** the three-state toggle is not shown and the off-canvas drawer works
  as before
