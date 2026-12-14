# Spec Delta

## ADDED Requirements

### Requirement: Publish action in the workspace

The workspace SHALL offer a publish action for an owner concept when sharing is enabled. It SHALL report created/updated/unchanged and refresh the concept to show `visibility: team`; when sharing is disabled it SHALL explain that instead of failing silently.

#### Scenario: Publish succeeds

- **WHEN** the user publishes a concept with sharing enabled
- **THEN** the workspace reports success and the concept shows as team-visible

#### Scenario: Sharing disabled is explained

- **WHEN** the user publishes while no shared directory is configured
- **THEN** the workspace shows `sharing_disabled`

### Requirement: Admin unpublish action

The workspace SHALL show an unpublish action for a team concept only when the caller is a platform admin, and SHALL show the refusal reason when a non-admin attempts it.

#### Scenario: Admin sees unpublish

- **WHEN** a platform admin opens a team concept
- **THEN** an unpublish action is available
