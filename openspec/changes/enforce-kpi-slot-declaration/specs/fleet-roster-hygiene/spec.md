# fleet-roster-hygiene — KPI slot declaration gate

## MODIFIED Requirements

### Requirement: Fleet member KPI slot declaration

Packs with `category: "fleet"` or `fleet.members` SHALL have every member
declare `kpiSlots`.

#### Scenario: missing kpiSlots rejected

Given a fleet pack manifest
And one member (`ref: "analyst"`) is missing `kpiSlots`
When `validatePackManifest` runs
Then the error SHALL be `kpi_slots_undeclared` naming `fleet.members['analyst']`

#### Scenario: empty array accepted

Given a fleet pack manifest
And one member has `kpiSlots: []`
When `validatePackManifest` runs
Then the validation SHALL pass