## ADDED Requirements

### Requirement: Hosted workspace volume is created without exposing a path

The server SHALL expose `POST /api/workspaces/hosted` accepting `{ ownerKind, ownerId }`. It SHALL create `<WORKSPACE_ROOT>/<ownerKind>/<ownerId>` where `<WORKSPACE_ROOT>` is the `WORKSPACE_ROOT` environment value, and SHALL return the workspace id and a claim handle — never the absolute path. When `WORKSPACE_ROOT` is unset the endpoint SHALL respond HTTP 501 and create nothing, so an unconfigured deployment behaves exactly as before this change.

#### Scenario: create for an owner

- **WHEN** the client posts `{ "ownerKind": "fleet", "ownerId": "acme-ops" }`
- **THEN** the server SHALL create the directory under `WORKSPACE_ROOT` and respond with a workspace id and claim handle, without returning the absolute path

#### Scenario: idempotent re-entry

- **WHEN** the same owner posts again
- **THEN** the server SHALL return the same workspace id and claim handle without failing or duplicating the directory

#### Scenario: unconfigured deployment rolls back

- **WHEN** `WORKSPACE_ROOT` is unset
- **THEN** the server SHALL respond HTTP 501 and create neither the directory nor a workspace record

### Requirement: Hosted workspaces are claimed through the shared claim protocol

A hosted workspace SHALL be divided into named units claimed through the same lease semantics as `fd-workspace-mcp`: `claim`, `renew`, `release`, and expiry-based takeover. At most one holder SHALL exist per unit at any moment; a second claim on a held unit SHALL fail with `reason: "claimed"`; an expired lease SHALL be takeover-able. The server SHALL NOT implement a second claim protocol.

#### Scenario: only one holder wins

- **WHEN** two principals claim the same unit concurrently
- **THEN** exactly one SHALL succeed and the other SHALL receive `ok: false, reason: "claimed"`

#### Scenario: expired lease is takeover-able

- **WHEN** the holder stops renewing past the lease TTL
- **THEN** another principal's claim on that unit SHALL succeed

#### Scenario: release frees the unit

- **WHEN** a holder releases its unit
- **THEN** a subsequent claim by any principal SHALL succeed and the read face SHALL report the unit free rather than stalled

### Requirement: Hosted workspace claims are attributed and metered on the existing planes

Every successful claim SHALL record the caller principal from `agent-principal-plane` and SHALL emit one metering event under the existing Wanxing aggregation (holder seconds × agents), with no new billing table.

#### Scenario: claim writes principal and metering

- **WHEN** a claim succeeds
- **THEN** the claim record SHALL carry the caller principal and a metering event SHALL be visible under the existing Wanxing usage aggregate for that owner
