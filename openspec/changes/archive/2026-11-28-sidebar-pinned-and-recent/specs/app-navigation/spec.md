## MODIFIED Requirements

### Requirement: The desktop navigation rail is collapsible

On md+ viewports the sidebar rail SHALL be collapsible into an **icon rail**
(56px) rather than disappearing: the collapsed rail SHALL keep every visible
navigation entry as an icon carrying its localized label as its accessible name
and tooltip, plus the connection status dot and the workbench/settings entries.
The collapsed rail SHALL remain 56px while the pointer moves over it — hovering
SHALL NOT widen the rail or move the content column; it SHALL only surface the
hovered entry's label as a tooltip. Expansion SHALL be explicit: the rail's pin
control (`nav-rail-pin`) or Ctrl/Cmd+B SHALL expand the rail to its permanent
240px form, and Ctrl/Cmd+B SHALL toggle that permanent state in both directions.
The collapsed state SHALL persist across reloads per browser, and the below-md
off-canvas drawer SHALL behave exactly as before. The desktop shell SHALL NOT
render a separate floating re-expand button pinned over the content area.

#### Scenario: collapse from the header toggle

- **WHEN** the user clicks the collapse toggle on a desktop viewport
- **THEN** the rail collapses to the icon rail and the content column takes the
  remaining width

#### Scenario: restore while collapsed

- **WHEN** the rail is collapsed and the user activates the rail's pin control
- **THEN** the rail is restored at 240px with the same nav content

#### Scenario: collapse keeps the navigation reachable

- **WHEN** the user clicks the collapse toggle on a desktop viewport
- **THEN** the rail shrinks to an icon rail that still shows one icon per visible
  navigation entry, and the content column takes the remaining width

#### Scenario: hover expands without moving the content

- **WHEN** the pointer enters the collapsed rail without clicking
- **THEN** the rail stays 56px and the content column does not move; only the
  hovered entry's label is offered as a tooltip

#### Scenario: expanding from the keyboard

- **WHEN** the rail is collapsed and a keyboard user activates the pin control
  (or presses Ctrl/Cmd+B)
- **THEN** the rail stays expanded at 240px

#### Scenario: pin while expanded

- **WHEN** the rail is collapsed and the user activates the rail's pin control
- **THEN** the rail stays expanded at 240px regardless of pointer position

#### Scenario: keyboard toggle

- **WHEN** the user presses Ctrl/Cmd+B on a desktop viewport
- **THEN** the rail toggles between the icon rail and the permanent expanded rail

#### Scenario: collapse persists across reloads

- **WHEN** the user collapses the rail and reloads the page on the same browser
- **THEN** the rail loads collapsed as an icon rail

#### Scenario: page titles are never covered

- **WHEN** the rail is collapsed on a desktop viewport
- **THEN** no shell control floats over the content area's header/title

#### Scenario: narrow viewport keeps the drawer

- **WHEN** the viewport is below md
- **THEN** the collapse toggle is not shown and the off-canvas drawer works as
  before
