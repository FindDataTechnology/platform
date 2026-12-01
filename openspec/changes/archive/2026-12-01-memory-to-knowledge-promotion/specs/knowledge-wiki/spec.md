# Spec Delta

## ADDED Requirements

### Requirement: Memory sources are accepted provenance

A concept MAY record provenance with `sources[].resource` of the form `memory:<project>/<path>` for text promoted from the owner's memory. Such a source SHALL be treated like any other source for display and lint; it MUST NOT be dereferenced by the knowledge bundle itself.

#### Scenario: Promoted concept keeps its memory source

- **WHEN** a concept promoted from memory is read
- **THEN** its sources list contains the `memory:` resource and the concept remains valid under lint
