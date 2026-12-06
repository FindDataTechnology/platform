# Spec Delta

## ADDED Requirements

### Requirement: Related is a concept edge family

The concept model SHALL accept `related` as a list of concept ids. Read models SHALL expose it, the index SHALL record each resolved entry as an edge, and lint SHALL warn when a related id does not exist.

#### Scenario: Read model exposes related

- **WHEN** a concept with `related` is read
- **THEN** the read model includes the list and the edge is counted in links
