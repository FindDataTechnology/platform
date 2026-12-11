# Spec Delta

## ADDED Requirements

### Requirement: Sessions can be shared and shares managed from the app

The app SHALL let the user create a share for a chat session and manage existing shares, matching mini-program parity: creating a share calls the same share endpoint the web and mini program use (`@platform/core` `createShare`), and existing shares SHALL be listable and revocable (`listShares` / `revokeShare`). The app MUST NOT open a second data path for shares.

#### Scenario: create a share from history
- **WHEN** the user chooses to share a session from the history surface
- **THEN** a share token is created via the shared endpoint and the user is given the resulting share link/card (no silent no-op)

#### Scenario: list and revoke existing shares
- **WHEN** the user opens the app's share management surface
- **THEN** existing shares are listed and can be revoked, and a revoked share disappears from the list after server confirmation

#### Scenario: share failure is honest
- **WHEN** creating or revoking a share fails (offline / server error)
- **THEN** the app surfaces the error and does not present the action as successful

#### Scenario: shares use the shared endpoint
- **WHEN** the app creates, lists, or revokes a share
- **THEN** it uses `@platform/core`'s share API (the same endpoints web/mini program use), MUST NOT introduce a parallel share path
