## MODIFIED Requirements

### Requirement: Shard decisions SHALL be observable

The shard router entrypoint SHALL, when `SHARD_DECISION_LOG=1` and a log key exists,
emit one structured stdout line per authenticated HTTP request:
`{emailHashPrefix, shard, via, status?}`. `via` SHALL be `"override"` for the override
map and `"hash"` for `shardFor`; `status` SHALL be `503` on `shard_unavailable`.
`emailHashPrefix` SHALL be `HMAC-SHA256(key, email.trim().toLowerCase())[:12]` with
`key = SHARD_LOG_HMAC_KEY || SESSION_SECRET`, stable per deployment.

#### Scenario: override hit is observable

- **WHEN** a request's email is pinned by the override map
- **THEN** one line is logged with `via: "override"` and the pinned `shard`

#### Scenario: hash placement is observable

- **WHEN** a request has no override and resolves by hash
- **THEN** one line is logged with `via: "hash"` and the hash-resolved `shard`

#### Scenario: unavailable shard is observable

- **WHEN** the resolved shard has no healthy executor (503 `shard_unavailable`)
- **THEN** one line is logged with the resolved `shard`, its `via`, and `status: 503`

### Requirement: Decision logs SHALL NOT expose identity

The decision line MUST NOT contain the user's email or any other PII — only a keyed
HMAC prefix. The prefix MUST be keyed so that it cannot be matched against an offline
dictionary of candidate emails. When `SHARD_DECISION_LOG=1` but no key is available, the
router MUST emit no decision line (fail closed); the legacy unkeyed SHA-256 prefix MAY be
emitted only when `SHARD_DECISION_LOG_ALLOW_UNKEYED=1` is explicitly set. With
`SHARD_DECISION_LOG` unset the router MUST emit no decision output.

#### Scenario: keyed prefix is not the bare hash

- **WHEN** a decision line is emitted with a key configured
- **THEN** `emailHashPrefix` equals the HMAC-SHA256 prefix and differs from `sha256(email)[:12]`

#### Scenario: missing key fails closed

- **WHEN** `SHARD_DECISION_LOG=1` and neither `SHARD_LOG_HMAC_KEY` nor `SESSION_SECRET` is set
- **THEN** no decision line is emitted

#### Scenario: unkeyed prefix only with explicit opt-in

- **WHEN** no key is available and `SHARD_DECISION_LOG_ALLOW_UNKEYED=1`
- **THEN** the legacy SHA-256 prefix is emitted

#### Scenario: no email on stdout

- **WHEN** any decision line is emitted
- **THEN** it contains only a hash prefix, never the full email

#### Scenario: switch off is silent

- **WHEN** `SHARD_DECISION_LOG` is not `1`
- **THEN** no decision line is emitted
