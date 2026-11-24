# Spec Delta

## ADDED Requirements

### Requirement: Skill annotations attach on every catalog read path

The five-locale skill annotation SHALL attach regardless of which catalog read path serves the entry, by normalizing the lookup to the annotation's own key form (the `pathToName` name, no leading slash) at the merge seam. A path whose entry names carry a prefix SHALL NOT miss an annotation held under the bare name, and the normalization MUST NOT rewrite the served `name`.

#### Scenario: Supply-store path attaches the annotation

- **WHEN** a skill is served by the supply-store read path with a named form carrying a path prefix, and `market-annotations.json` holds an annotation under the bare name
- **THEN** the served entry carries the five-locale `annotation`, identically to the bridge path

#### Scenario: No annotation is invented

- **WHEN** no annotation exists under either the raw or normalized name
- **THEN** the entry renders raw as before, and no annotation key is fabricated

#### Scenario: The served name is unchanged

- **WHEN** the lookup normalizes a prefixed name to attach the annotation
- **THEN** the entry's `name` field is still the prefixed form the registry serves, so install-by-name is unaffected
