# Spec Delta

## ADDED Requirements

### Requirement: Exported skill entries carry their curated annotation when one exists

The plaza export SHALL carry a skill's curated five-locale annotation into its exported entry when the skills face makes one available upstream, rendering each slot from the annotation's human track rather than zh source text. The zh-in-all-slots fallback applies only to skills with no annotation coverage. The export SHALL NOT read a translation asset the pipeline does not produce.

#### Scenario: An annotated skill renders five distinct locales

- **WHEN** the export runs against a skills face whose entries carry annotations
- **THEN** each annotated skill's exported entry has a distinct summary per locale slot drawn from the annotation, and only un-annotated skills repeat the zh text across slots

#### Scenario: Un-annotated skills stay honest

- **WHEN** a skill has no annotation coverage
- **THEN** its entry carries the zh source text in all five slots with provenance unchanged, never a fabricated translation and never an omission
