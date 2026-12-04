## ADDED Requirements

### Requirement: Shard decisions SHALL be observable

The shard router entrypoint SHALL emit, when `SHARD_DECISION_LOG=1`, one structured
stdout line per authenticated HTTP request naming the decision:
`{emailHashPrefix, shard, via, status?}`. `via` SHALL be `"override"` when the shard
came from the persistent override map and `"hash"` when it came from `shardFor`.
`status` SHALL be `503` when the decision yields `shard_unavailable`.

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

The decision line MUST NOT contain the user's email or any other PII — only a
fixed-length hash prefix. With `SHARD_DECISION_LOG` unset the router MUST emit no
decision output.

#### Scenario: no email on stdout

- **WHEN** any decision line is emitted
- **THEN** it contains only a hash prefix, never the full email

#### Scenario: switch off is silent

- **WHEN** `SHARD_DECISION_LOG` is not `1`
- **THEN** no decision line is emitted
