## MODIFIED Requirements

### Requirement: The desktop navigation rail is collapsible

On md+ viewports the sidebar rail SHALL be collapsible into an **icon rail**
(56px) rather than disappearing: the collapsed rail SHALL keep the brand, every
visible navigation entry as an icon (with its localized label as the accessible
name and tooltip), the connection status dot, and the workbench/settings
entries. Hovering the collapsed rail SHALL expand it as a 240px overlay
(without reflowing the content column); leaving SHALL collapse it back. The
expanded overlay SHALL offer a pin control that makes the expanded rail
permanent, equivalent to uncollapsing; the pin and Ctrl/Cmd+B SHALL be the
keyboard-reachable expansion path, and every rail icon SHALL carry its
localized label as its accessible name. Ctrl/Cmd+B SHALL toggle the
permanent state in both directions, the collapsed state SHALL persist across
reloads per browser, and the below-md off-canvas drawer SHALL behave exactly as
before. The desktop shell SHALL NOT render a separate floating re-expand button
pinned over the content area.

#### Scenario: collapse from the header toggle

- **WHEN** the user clicks the collapse toggle on a desktop viewport
- **THEN** the rail collapses to the icon rail and the content column takes the
  remaining width

#### Scenario: restore while collapsed

- **WHEN** the rail is collapsed and the user activates the rail's pin control
  (or hovers and then pins)
- **THEN** the rail is restored at 240px with the same nav content

#### Scenario: collapse keeps the navigation reachable

- **WHEN** the user clicks the collapse toggle on a desktop viewport
- **THEN** the rail shrinks to an icon rail that still shows one icon per visible
  navigation entry, and the content column takes the remaining width

#### Scenario: hover expands without moving the content

- **WHEN** the rail is collapsed and the pointer enters the rail
- **THEN** the rail expands as a 240px overlay showing the full navigation
  (labels, families, session region, footer) and the content column does not
  change width

#### Scenario: expanding from the keyboard

- **WHEN** the rail is collapsed and a keyboard user activates the pin control
  (or presses Ctrl/Cmd+B)
- **THEN** the rail stays expanded at 240px

#### Scenario: pin while expanded

- **WHEN** the rail is collapsed, expanded by hover, and the user activates the
  pin control
- **THEN** the rail stays expanded at 240px after the pointer leaves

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
