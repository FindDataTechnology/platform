# Spec Delta

## ADDED Requirements

### Requirement: Production seed configuration is reusable data

The curated import SHALL accept a seed configuration file naming the source set and spec list, so the production seed is reproducible without remembering CLI flags. An invalid or missing config SHALL fail with a named error before writing anything.

#### Scenario: Config drives the import

- **WHEN** the seed runs from a configuration file
- **THEN** exactly the configured sources/specs are imported and the run prints the config path

#### Scenario: Missing config is explicit

- **WHEN** the named config file does not exist
- **THEN** the command fails before any write
