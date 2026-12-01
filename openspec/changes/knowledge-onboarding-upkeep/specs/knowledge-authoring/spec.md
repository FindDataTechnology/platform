# Spec Delta

## ADDED Requirements

### Requirement: Rename action in the workspace

The authoring workspace SHALL expose a rename action for a concept id. The action SHALL require confirmation, SHALL refuse a colliding target with a visible error, and after success SHALL show the renamed concept and its updated backlinks.

#### Scenario: Rename from the editor

- **WHEN** the user confirms a rename to an unused id
- **THEN** the workspace opens the renamed concept and its backlinks reflect the new id

#### Scenario: Rename collision is visible

- **WHEN** the user requests a rename to an existing id
- **THEN** the workspace shows the error and the concept stays at its old id

### Requirement: Link graph and map view

The workspace SHALL offer a graph or map view of concepts and their links, derived from the existing link index. It SHALL let the user open a concept from the view. When the graph cannot render, the workspace SHALL fall back to the concept list with an explicit explanation rather than an empty canvas.

#### Scenario: Open a concept from the graph

- **WHEN** the user selects a node in the graph
- **THEN** the corresponding concept opens in the editor

#### Scenario: Graph failure degrades to list

- **WHEN** the graph view cannot initialize
- **THEN** the list remains usable and the failure is explained

### Requirement: Map page navigation

The generated `index.md` and author MOC pages SHALL be reachable from the workspace as navigation, not only as editable files. Opening a map SHALL show its links as navigable entries.

#### Scenario: Navigate through a map

- **WHEN** the user opens the generated map or a MOC concept
- **THEN** its concept links are presented as entries that open the target concepts
