## ADDED Requirements

### Requirement: Featured entries carry complete locale display fields

The `featured` flag SHALL be honored only for entries whose name and description have display-field overlay values in all five supported locales (en, zh-CN, es, fr, ja). An entry missing any overlay SHALL be excluded from the featured set and SHALL remain visible in the ordinary listing under the existing locale fallback contract. Completing the missing overlay SHALL restore the entry to the featured set without changing its pack id, version, or listing identity.

#### Scenario: no Chinese display fields in a translated first screen

- **WHEN** a visitor views the market with locale=en
- **THEN** every featured entry renders a name and description sourced from the en overlay, and no featured entry falls back to the zh main track

#### Scenario: an incomplete entry is demoted but not hidden

- **WHEN** a featured entry loses one of its five locale overlays
- **THEN** it is no longer presented in the featured set, is still reachable in the ordinary list, and its pack id and version are unchanged

#### Scenario: completing an overlay restores the feature

- **WHEN** the missing overlay is added to an entry that was demoted from featured
- **THEN** the entry returns to the featured set at its prior position and keeps its existing display fields in the other four locales

### Requirement: Narrow viewports collapse the market filter rail

At a viewport of 390px the market SHALL collapse its filter controls into a single summary affordance stating the number of active filters. The first pack entry SHALL be visible within the initial viewport without scrolling past the filter rail. Activating the summary SHALL reveal the line, domain, and unclassified filters; collapsing SHALL NOT clear any selected filter. Wide viewports keep the filters visible, and the collapse SHALL apply to every host of the shared market view.

#### Scenario: first card is reachable on a phone

- **WHEN** the market renders at 390px with no active filters in any of the five locales
- **THEN** the first pack entry is visible within the initial viewport and the document does not scroll horizontally

#### Scenario: wide viewports keep the current layout

- **WHEN** the market renders at 1280px or wider
- **THEN** the line, domain, and unclassified filters are visible without activating the summary

#### Scenario: both hosts collapse the same way

- **WHEN** the shared market view renders on the facet shell and on the 壹座 Store tab at 390px
- **THEN** both hosts collapse the filter rail behind the same summary affordance

### Requirement: Market filter state survives a reload

Filter values and the market filter rail's expanded/collapsed state SHALL survive a page reload, in every host that renders the shared market view.

#### Scenario: active filters survive the round trip

- **WHEN** a viewer selects a line filter, expands or collapses the summary, and reloads the page
- **THEN** the same line filter remains applied, the summary reports the active count, and the expanded/collapsed state is restored

#### Scenario: an old link without the collapse parameter stays usable

- **WHEN** a viewer opens a market deep link that carries filter values but no collapse parameter
- **THEN** the filter values are still applied and the rail starts collapsed
