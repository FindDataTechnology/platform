## MODIFIED Requirements

### Requirement: Role-based visibility

An entry with a non-empty `roles` array SHALL be included in `GET /api/catalog` only when the requesting user's groups intersect the entry's `roles`. Entries with empty or absent `roles` SHALL be visible to everyone. When authentication is off, the requester is the machine owner and all entries SHALL be visible — matching the auth-off owner semantics of administrator gating and market visibility filtering (a deployment with no identities has no one to exclude).

In addition, a chat-mode entry whose id is in the **requesting user's hidden set** SHALL be excluded from the requester-facing catalog — both `GET /api/catalog` and the `agents` WebSocket message. The hidden set SHALL be a per-requester cell-level preference (openspec: agent-roster-management), SHALL default to empty, and SHALL be readable and writable through `GET`/`PUT /api/agent/hidden` gated on the requesting identity. Exclusion SHALL be purely subtractive: it SHALL NOT change any included entry's shape, SHALL NOT affect the built-in local agent (its id SHALL NOT be hideable), and SHALL NOT be observable by any other requester.

The hidden set SHALL NOT affect the server-side entry set used for **dispatch and execution resolution** (the unfiltered chat-agent roster that cron jobs and fleet posts resolve a persona against). A hidden entry SHALL remain resolvable there, so an existing binding never degrades to an unresolvable target.

#### Scenario: Role-gated entry hidden from plain users

- **WHEN** a user with groups `["dev"]` requests the catalog and an entry declares `roles: ["admin"]`
- **THEN** that entry is absent from the response

#### Scenario: Auth-off requester sees role-gated entries

- **WHEN** authentication is off and the catalog contains entries declaring `roles`
- **THEN** those entries are present in the response, because the requester is the machine owner

#### Scenario: Hidden entry leaves the requester's catalog

- **WHEN** a user hides a chat agent and then requests `GET /api/catalog`
- **THEN** that entry is absent from the response, every other entry is byte-identical to its pre-hide shape, and an unhide restores it

#### Scenario: Hidden entry still resolves for dispatch

- **WHEN** an entry is hidden by the requester and a cron job or fleet post is bound to that entry's id
- **THEN** the server still resolves that id to a live persona when the job or post fires

#### Scenario: The built-in local agent is never hidden

- **WHEN** a request attempts to add the built-in local agent's id to the hidden set
- **THEN** the request is rejected and the hidden set is unchanged

## ADDED Requirements

### Requirement: Hidden set is validated and self-healing

`PUT /api/agent/hidden` SHALL accept the complete desired hidden set (not a delta) as a list of entry ids, SHALL reject non-string or empty ids, SHALL de-duplicate, and SHALL store an empty list as "no preference" rather than as a stored empty value. Entries in the stored set that no longer exist in the merged catalog SHALL be tolerated: the catalog projection SHALL ignore unknown ids, and the management surface SHALL NOT claim a departed role is still hidden.

#### Scenario: Storing an empty set clears the preference

- **WHEN** a user submits an empty hidden list
- **THEN** no hidden preference remains stored and the catalog is unfiltered

#### Scenario: A departed id does not break the catalog

- **WHEN** the stored hidden set names an id whose pack has since been uninstalled
- **THEN** the catalog serves normally and that id simply matches nothing to filter