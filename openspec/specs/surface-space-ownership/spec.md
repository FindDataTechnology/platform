# surface-space-ownership Specification

## Purpose
Defines who owns the space inside the content area: auxiliary surfaces are
closable rails rather than permanent columns, canvas surfaces spend the whole
available width, and every surface remembers the reader's own collapse choice.

## Requirements

### Requirement: Auxiliary rails are closable, never permanently reserved

A surface that renders a sticky auxiliary column beside its content (facet rail,
section outline, plan panel, document library, inspector, roster) SHALL offer a
control that collapses that column, and SHALL remember the choice per surface
per browser. While collapsed the column SHALL occupy no width and the content
SHALL take the whole remaining row. The default SHALL be expanded, so a reader
who never touches the control sees the surface exactly as it is today.

#### Scenario: collapse gives the content the whole row
- **WHEN** the reader collapses the facet rail on the materials market
- **THEN** the rail takes no width, the card grid spans the full row, and the
  shell's own navigation column is unaffected

#### Scenario: the choice survives a reload
- **WHEN** the reader collapses a surface's auxiliary column and reloads that surface
- **THEN** the column loads collapsed on that surface

#### Scenario: choices are independent per surface
- **WHEN** the reader collapses the filter rail on the market and then opens the
  pack detail page
- **THEN** the detail page's own outline control keeps its own state, and the
  market's choice does not leak into it

#### Scenario: a deployment that shows no rail shows no control
- **WHEN** a surface resolves without an auxiliary column (narrow viewport, or a
  surface that has none)
- **THEN** no collapse control renders and no empty gutter is reserved

### Requirement: Canvas surfaces spend the available width

List, board, console, and market surfaces whose content is scanned rather than
read as prose SHALL NOT cap their width below the available content width.
Prose sections (pack description, share page) MAY keep a readable line-length
cap. A width cap SHALL NOT be the mechanism that keeps an auxiliary column from
collapsing.

#### Scenario: board blocks use the full width on a wide viewport
- **WHEN** a line board renders on a viewport wider than its former cap
- **THEN** its blocks and tables span the available content width

#### Scenario: prose keeps a readable measure
- **WHEN** the pack detail page renders its description on a very wide viewport
- **THEN** the prose column keeps a readable line-length cap while the page's
  structural regions still use the available width

### Requirement: The materials market tiles by available width

The 壹座 materials market SHALL lay its cards out in a multi-column grid whose
column count follows the container width, continuing to add columns past the
current four-column ceiling on wider viewports. The grid SHALL NOT be a single
vertical column on a wide viewport. Card content and testids SHALL be identical
to the row layout's.

#### Scenario: wide viewport grows past four columns
- **WHEN** the market renders inside a container wide enough for more than four
  tile columns
- **THEN** the grid adds further columns rather than stretching four

#### Scenario: narrow viewport still reads as one column
- **WHEN** the market renders in a narrow container
- **THEN** the grid resolves to a single column and every card stays readable

#### Scenario: collapsing the rail widens the grid
- **WHEN** the reader collapses the market's filter rail
- **THEN** the same card set reflows into the newly available columns without a reload
