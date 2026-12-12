# cell-gateway Specification

## Purpose

Defines the hosted deployment's front door: a gateway that authenticates users, routes each session to that user's isolated cell, keeps WebSocket connections sticky to the owning cell, and manages cell lifecycle including the scheduled-job preservation rule during idle reaping.

## Requirements

### Requirement: The gateway authenticates users before any cell traffic

The hosted deployment SHALL front all cells with a gateway that authenticates every request and WebSocket upgrade before routing. Browser traffic SHALL be authenticated through the platform's Logto identity provider; mini-program client traffic SHALL be authenticated through platform tokens issued by the WeChat login exchange (see `miniprogram-auth`). Unauthenticated browser navigation SHALL be redirected to login; unauthenticated API and WebSocket requests — from any client — SHALL be rejected. The gateway SHALL NOT forward unauthenticated traffic to any cell.

#### Scenario: anonymous request never reaches a cell

- **WHEN** an unauthenticated request arrives at the hosted deployment
- **THEN** the gateway responds with a login redirect (browser navigation) or `401` (API/WebSocket, including mini-program clients) without contacting any cell

#### Scenario: authenticated session routes to the user's cell

- **WHEN** a request with a valid authenticated session for user A arrives
- **THEN** the gateway routes it to user A's cell (starting one if none is running)
- **AND** the cell receives the user's verified identity, never a client-supplied one

#### Scenario: mini-program token routes to the WeChat user's cell

- **WHEN** a request arrives carrying a valid platform token issued for a WeChat openid
- **THEN** the gateway routes it to that openid's stable cell (starting one if none is running) and injects the token-derived verified identity, exactly as for a Logto session

#### Scenario: identity headers from a mini-program client are not trusted

- **WHEN** a mini-program request supplies identity headers of its own alongside a valid token
- **THEN** the gateway strips the client-supplied headers and injects only the verified token-derived identity, mirroring the browser path

### Requirement: WebSocket connections are sticky to the owning cell

The gateway SHALL route a user's WebSocket traffic to that same user's cell for the lifetime of the connection, and SHALL route reconnects from the same authenticated user to the same cell while it exists. A WebSocket SHALL never be connected to another user's cell.

#### Scenario: long-lived socket stays on its cell

- **WHEN** user A's WebSocket is established and user A's cell is restarted
- **THEN** the socket is served by user A's (new) cell after its session state resumes, not by any other user's cell

#### Scenario: concurrent users never share a runtime

- **WHEN** users A and B hold active chat streams at the same time
- **THEN** each stream's events (text, tool calls, session list, completions) reach only that user's connections

### Requirement: Cells start on demand and are always-on by default

The gateway SHALL spawn, suspend, wake and destroy cells as directed by the durable cell
registry and each cell's residency policy: `always` cells are kept resident while
the gateway runs; a cell of policy `on_demand` SHALL be started for traffic or for a due
scheduled task; a cell of policy `ephemeral` follows traffic alone. An idle
`suspended` cell whose scheduled work is due SHALL be woken by the gateway's duty ring rather
than held resident — the former "enabled cron jobs or bots block reaping" exemption is
superseded for registry-tracked deployments (a legacy no-registry deployment mode keeps the
cron/bot reaping exemption byte-for-byte). Scheduled work due for wake covers cron-expression
jobs, interval recurring jobs, and future one-shot jobs per the lifecycle semantics
(openspec: cell-lifecycle). Cold-parking a cell means the user's chat cold-starts on next visit, and due work runs via wake — with the
honest caveat that a wake requires the gateway to be running.

#### Scenario: due scheduled work wakes a suspended cell

- **WHEN** a `suspended` cell holds an interval recurring job whose next occurrence is due
- **THEN** the duty ring wakes the cell so the in-cell task engine can fire the occurrence
- **AND** the cell is parked again after its quiet period

#### Scenario: first visit cold-starts the user's cell

#### Scenario: scheduled jobs block reaping

#### Scenario: concurrent first requests spawn one cell

#### Scenario: replacing a record terminates the old process

#### Scenario: no orphan process survives record removal

#### Scenario: low headroom refuses residency with a readable reason

#### Scenario: headroom recovery re-admits residency

#### Scenario: unreadable metrics fail open

#### Scenario: legacy no-registry deployments keep the reaping exemption

- **WHEN** a legacy deployment without a cell registry holds enabled cron jobs or bots
- **THEN** the reaping exemption behavior is preserved byte-for-byte

### Requirement: Identity headers are trusted only from the gateway

A cell running in hosted mode SHALL honor proxy-injected identity headers only when the connection originates from the configured gateway; identity headers arriving from any other source SHALL be rejected or stripped. The gateway-to-cell trust SHALL be restricted by network reachability or a shared secret configured at deployment.

#### Scenario: direct-to-cell spoof attempt fails

- **WHEN** a client bypasses the gateway and sends a request with identity headers directly to a cell in hosted mode
- **THEN** the cell does not treat those headers as an authenticated identity

### Requirement: Gateway health and routing are observable

The gateway SHALL expose its own health endpoint and SHALL report per-user cell status (running, starting, stopped) to authenticated administrative requests. A cell that fails to start or exits unexpectedly SHALL surface as an error to that user's traffic and in the administrative status, without affecting other users' cells.

#### Scenario: one user's cell failure does not affect others

- **WHEN** user A's cell crashes
- **THEN** user A sees an error or cold-start retry
- **AND** user B's cell and traffic are unaffected

### Requirement: Demo cells run under a bounded lifecycle distinct from account cells

Cells started for demo identities (see the `mp-demo-mode` capability) SHALL be
managed separately from account cells: the gateway SHALL cap how many demo
cells run concurrently, SHALL stop a demo cell after a short configurable idle
window even when general idle reaping is disabled, and SHALL delete a demo
cell's data directory when the cell is stopped. Account cells SHALL keep the
existing resident, persistent contract regardless of demo-cell activity.

#### Scenario: demo reaping is independent of the deployment-wide setting

- **WHEN** idle reaping is disabled for account cells and a demo cell exceeds the demo idle window
- **THEN** the demo cell is stopped and its data directory is deleted, while account cells remain running

#### Scenario: account cells are unaffected by demo cleanup

- **WHEN** a demo cell is reaped and deleted
- **THEN** every account cell keeps running with its data directory intact

### Requirement: The gateway shuts down gracefully on termination signals

On SIGTERM or SIGINT, the gateway SHALL stop its cells through the cell registry (the "no cell outlives the gateway" invariant), close its auxiliary registries (share-token store, and the pack registry when running in pack mode), and exit with code 0 — in that order of precedence, with cell shutdown never skipped. A failure in any auxiliary close SHALL be isolated (logged, non-fatal) rather than aborting the shutdown chain. The shutdown path SHALL be mode-safe: the pack registry's close SHALL be reached identically in pack mode and facet-proxy mode (a no-op or guarded call in the latter), and neither mode SHALL reference an undefined binding.

#### Scenario: Pack-mode gateway exits cleanly on SIGTERM

- **WHEN** a gateway running in pack-registry mode (no FACET_BASE_URL) receives SIGTERM with cells resident
- **THEN** it SHALL log the cell stop, stop its cells via the registry, close the share and pack registries, and exit 0 — with no unhandled rejection or ReferenceError

#### Scenario: A failing auxiliary close does not skip cell shutdown

- **WHEN** the share-registry or pack-registry close throws during shutdown
- **THEN** the error SHALL be logged and swallowed, and the cell registry shutdown SHALL still run to completion before exit

### Requirement: Gateway-spawned cells advertise auth paths that exist in the deployment

The gateway SHALL configure every spawned cell with auth entry and exit paths that resolve to routes the deployment actually serves, so identity-sensitive UI (login and sign-out actions) built from the cell's `GET /api/auth/me` never targets a dead route. In the hosted gateway topology — where the gateway is the sole Logto client and no edge oauth2-proxy exists — cells SHALL report the gateway's login initiator (`/auth/login`) and logout route (`/api/auth/logout`) rather than the forward-auth-era defaults. Sign-out through the reported route SHALL clear the gateway session cookie and, when end-session is enabled, terminate the Logto SSO session before returning the browser to the site root.

#### Scenario: cell reports the gateway's logout route

- **WHEN** an authenticated user's browser fetches `/api/auth/me` through the gateway in the hosted topology
- **THEN** the response's `logoutUrl` names the gateway's logout route (`/api/auth/logout`), not the `/oauth2/sign_out` default

#### Scenario: sign-out clears the session and ends the SSO session

- **WHEN** the user activates the sign-out action built from that `logoutUrl`
- **THEN** the gateway clears its session cookie and redirects to the identity provider's end-session endpoint with its client id and a registered post-sign-out redirect, and the browser returns to the site root with no usable session

#### Scenario: self-hosted forward-auth deployments keep their defaults

- **WHEN** a single-process deployment runs behind a forward-auth edge (oauth2-proxy) with no gateway
- **THEN** the default `AUTH_LOGIN_PATH`/`AUTH_LOGOUT_PATH` values (`/oauth2/start`, `/oauth2/sign_out`) still apply and are served by that edge

### Requirement: Cell task telemetry reaches the fleet plane read-only

The gateway MAY be configured (fleet ingest URL + credential + sample interval) to sample the
task stats endpoint of every live cell it owns and report one `cell_stats` event per cell per
tick to the fleet ingest channel — the same observation plane runner heartbeats use. Unconfigured
SHALL mean the reporter does not run (zero behavior change). Reporting SHALL be best-effort and
log-only: a failed sample or ingest NEVER affects cell traffic, and SHALL NOT block request
handling. The channel is one-directional telemetry — no control action SHALL be introduced that
reaches into a cell through it.

#### Scenario: Unconfigured default changes nothing

- **WHEN** the gateway runs without the fleet ingest configuration
- **THEN** no sampler runs, no outbound fleet traffic occurs, and cell routing behaves identically

#### Scenario: Live cells are sampled and reported per tick

- **WHEN** the reporter is configured and two cells are live
- **THEN** each tick posts a `cell_stats` event per live cell carrying that cell's stats snapshot,
  addressed by a stable per-cell identity

#### Scenario: A dead or erroring cell degrades to absence

- **WHEN** a cell's stats sample fails or the cell has exited
- **THEN** that cell contributes no event that tick (stale rows age out of the board window on
  their own) and the remaining cells are still reported

### Requirement: The gateway persists a durable cell registry and re-arms demand at boot

The gateway SHALL persist the cell registry (per `cell-lifecycle`) in its own durable store
and SHALL treat it as the source of truth for which cells exist. On startup the gateway
SHALL enumerate the registry and rebuild the demand surface without waiting for user
traffic: cells of policy `always` SHALL be spawned; cells of policy `on_demand` with
scheduled obligations SHALL have their wake timers re-armed from the persisted task
schedules; cells past their `ephemeral` bound SHALL enter the destroy flow. A cell whose
registry state and live process disagree SHALL be reconciled toward the registry (extra
process stopped, missing obligation re-armed).

#### Scenario: rolling the gateway no longer silences fleets

- **WHEN** the gateway restarts while account cells hold enabled scheduled work
- **THEN** after boot, before any user returns, the gateway has rebuilt each cell's demand
  surface — `always` cells spawning and wake timers armed — so fleet rounds resume firing
  on their schedule

#### Scenario: registry row survives process loss

- **WHEN** a cell process dies unexpectedly (crash, kill) and the gateway itself stays up
- **THEN** the registry row persists with its residency policy and workload summary, and the
  cell's next demand (traffic or due schedule) spawns a fresh process against the same row

### Requirement: Duty ring wakes suspended cells at their due schedule

The gateway SHALL run a duty loop that evaluates `suspended`/`on_demand` cells' persisted
task schedules (cron expressions and timezones in the data-root task records) and SHALL
spawn a cell when one of its obligations comes due. The duty decision SHALL read only
persisted data (registry rows and data-root task records) and SHALL NOT probe or spawn a
cell merely to inspect it. After the woken cell's obligations drain and its quiet period
lapses, the gateway SHALL suspend it again.

#### Scenario: due schedule wakes the cell, quiet suspends it

- **WHEN** a `suspended` cell's persisted cron schedule reaches a due occurrence
- **THEN** the duty ring spawns the cell, its task engine executes the round (including any
  applicable catch-up), and after the quiet period the cell is `suspended` once more

#### Scenario: duty decision is pure and read-only

- **WHEN** the duty loop evaluates a cell with no live process
- **THEN** the decision derives entirely from registry data and the data-root task records,
  with no probe or temporary spawn of that cell

### Requirement: Operator-driven cell destroy with audit tombstone

The gateway SHALL offer an administrative destroy action for an account cell (subscription
end, expiry, operator teardown): it SHALL refuse while the cell has a running process unless
forced, stop the cell, remove its data root, and leave a tombstone row in the registry with
the destroy reason and timestamp. Destroyed-user traffic SHALL NOT respawn the cell (the
tombstone suppresses the demand surface until the row is explicitly cleared by an operator).

#### Scenario: destroy refuses over live work unless forced

- **WHEN** an operator destroys an account cell that has a live process, without the force
  flag
- **THEN** the action is refused naming the live state; with the force flag the cell is
  stopped, its data root removed, and a tombstone recorded

#### Scenario: destroyed user does not respawn on traffic

- **WHEN** an authenticated request arrives for a destroyed cell
- **THEN** the gateway does not spawn a cell for it and answers with the destroyed state

### Requirement: Idle liveness follows the user's connection, not just HTTP traffic

The gateway SHALL treat a cell as live while the user holds an attached proxied WebSocket, and
SHALL start a cell's idle clock when the cell begins serving rather than when its process was
forged: a cold boot takes seconds, and counting that boot as idle let the reaper stop a cell
before it could serve the request that spawned it. Requests that queue behind an in-flight
spawn SHALL also count as traffic once that spawn materializes, because they are the demand the
cell is being started for.

A cell reaped for quiet SHALL NOT lose the user's work: scheduled jobs live in the cell's store
and are restored when the cell cold-starts or is woken by the duty ring.

#### Scenario: an attached WebSocket keeps the cell from being reaped

- **WHEN** a user's chat sits on its proxied WebSocket for longer than the idle window without issuing any HTTP request
- **THEN** the gateway does not reap that user's cell while the socket is attached
- **AND** the cell is eligible for reaping again only after the socket closes and the window elapses

#### Scenario: a cold boot is not counted as idle time

- **WHEN** a first request has to spawn a cell and the boot takes longer than the idle window
- **THEN** the cell is not reaped before it begins serving, and the request is answered by the cell that was started for it
- **AND** further requests arriving while that spawn is in flight keep it alive instead of being aged out and retried into a new spawn

#### Scenario: parking a cell preserves its scheduled work

- **WHEN** a cell holding an enabled cron job is reaped for quiet under its residency policy
- **THEN** the job is still present after the cell cold-starts on the user's next request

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

### Requirement: A forwarding failure SHALL mark the shard unhealthy

When forwarding a request (HTTP or WebSocket upgrade) fails with a transport
error that means the executor is unreachable — `ECONNREFUSED`, `EHOSTUNREACH`,
`ENETUNREACH`, `ETIMEDOUT`, `ECONNRESET`, `EAI_AGAIN`, or a timeout — the router
SHALL mark that shard unhealthy for a cooldown period. A request-level error
answered by a reachable cell MUST NOT mark the shard unhealthy.

#### Scenario: a dead executor stops receiving traffic

- **WHEN** the shard's executor refuses the connection (`ECONNREFUSED`) on a forwarded request
- **THEN** the router marks the shard unhealthy
- **AND** the next request bound to that shard is answered `503` at the router instead of being forwarded

#### Scenario: a reachable cell's own error is not a death sentence

- **WHEN** the executor accepts the connection and answers a request with an error status
- **THEN** the shard is not marked unhealthy

### Requirement: An unhealthy shard SHALL answer 503 + Retry-After, never reroute

While a shard is unhealthy, the router SHALL answer its requests with `503` and a
`Retry-After` header without forwarding, and MUST NOT reroute them to another
shard. After the cooldown expires the shard is treated as healthy again so the
next request acts as the probe; a probe that fails SHALL re-arm the cooldown.

#### Scenario: cooldown refusal names no other shard

- **WHEN** a request is refused during the cooldown
- **THEN** the response carries a `Retry-After` header
- **AND** its body names only the requested shard index and no other shard's host or port

#### Scenario: the shard recovers after the cooldown

- **WHEN** the cooldown has expired and the executor is reachable again
- **THEN** the next request is forwarded normally
- **AND** if that probe still fails, the shard is marked unhealthy for another cooldown

### Requirement: Active health probing SHALL be opt-in

The router MAY probe each executor's `GET /healthz` on an interval controlled by
`SHARD_ACTIVE_PROBE_SECS`. When the variable is unset or `0`, no active probe
runs and health is learned only from forwarding failures. A probe that fails or
times out SHALL mark the shard unhealthy; a 2xx response SHALL mark it healthy.

#### Scenario: active probe is off by default

- **WHEN** `SHARD_ACTIVE_PROBE_SECS` is unset or `0`
- **THEN** no active `/healthz` probe runs

#### Scenario: a failing active probe takes the shard out

- **WHEN** an active probe gets a non-2xx response or times out
- **THEN** the shard is marked unhealthy

### Requirement: A cell-down response SHALL NOT expose the executor address

When a forwarded request fails because the executor is unreachable, the gateway
SHALL answer a programmatic client with a generic error body (`Cell unavailable`)
that carries no upstream host, port, or transport detail. The concrete failure
MAY be logged server-side only after redacting any `host:port` address.

#### Scenario: JSON failure body is generic

- **WHEN** an API request fails to connect to the executor with `ECONNREFUSED 127.0.0.1:41234`
- **THEN** the response body is `{"error":"Cell unavailable"}`
- **AND** it contains no `127.0.0.1:41234` or any other executor address

#### Scenario: the detail is still diagnosable for operators

- **WHEN** the same failure is logged
- **THEN** the log names the failure kind (e.g. `ECONNREFUSED`)
- **AND** the executor address appears only as a redacted `<host:port>`

### Requirement: Anonymous shard-0 forwarding SHALL share the passive health signal

When the router forwards unauthenticated traffic (login surface, pages, static
assets, SPA shell) to shard 0, a transport failure that means the executor is
unreachable SHALL mark shard 0 unhealthy, exactly as the authenticated path
does. A request-level error answered by a reachable executor MUST NOT mark it
unhealthy.

#### Scenario: anonymous failure takes shard 0 out

- **WHEN** an anonymous forwarded request gets `ECONNREFUSED`
- **THEN** the next anonymous request is answered `503` at the router with a `Retry-After` header
- **AND** it is not forwarded to shard 0 during the cooldown

### Requirement: Upstream forwarding SHALL be bounded by a timeout

The router's HTTP and WebSocket forwarding SHALL apply an upstream deadline
configured by `SHARD_UPSTREAM_TIMEOUT_MS` (milliseconds; default `30000`; `0`
disables; invalid values fall back to the default). The deadline SHALL cover
connection establishment and the wait for the first upstream answer — the HTTP
response headers or the WebSocket handshake reply. A response or stream that has
started answering MUST NOT be cut off.

#### Scenario: a normal response is not cut off

- **WHEN** the executor answers within the deadline
- **THEN** the response is forwarded unchanged
- **AND** the shard is not marked unhealthy

### Requirement: An upstream timeout SHALL fail the request with 503 and mark the shard unhealthy

On expiry of the deadline the router SHALL abort the upstream request, mark that
shard unhealthy, and answer the caller `503` with a `Retry-After` header. A
client that disconnects or errors first MUST NOT mark the shard unhealthy.

#### Scenario: an executor accepts the connection and never answers

- **WHEN** a forwarded HTTP request's executor accepts the connection but no response headers arrive within the deadline
- **THEN** the upstream request is aborted
- **AND** the caller receives `503` with `Retry-After`
- **AND** the shard is marked unhealthy
- **AND** the next request bound to that shard is answered `503` at the router without being forwarded

#### Scenario: a client disconnect is not executor death

- **WHEN** the client disconnects before the executor answers
- **THEN** the upstream request is aborted
- **AND** the shard is not marked unhealthy

#### Scenario: a WebSocket upstream never completes the handshake

- **WHEN** an upgrade's upstream accepts the connection but no handshake reply arrives within the deadline
- **THEN** the client socket receives `503` with `Retry-After`
- **AND** the shard is marked unhealthy
- **AND** the next upgrade bound to that shard is answered `503` at the router without dialling the executor again

### Requirement: Upstream death after headers fails the client promptly

When a cell's response connection dies after the response headers have been sent but before the body completes, the gateway SHALL terminate the client connection promptly instead of leaving it open. The gateway SHALL NOT impose a total-duration cap on a streaming response that is still delivering data; it MAY apply a configurable idle timeout (`GATEWAY_PROXY_IDLE_TIMEOUT_MS`, default disabled) that closes only a stream which has produced no data for the configured interval.

#### Scenario: cell killed mid-body closes the client

- **WHEN** a cell sends response headers and part of the body, then its connection is destroyed before the body completes
- **THEN** the gateway terminates the client's response promptly rather than leaving it to hang until the client's own timeout
- **AND** the bytes already delivered are the bytes the client received

#### Scenario: a normal long stream is not truncated

- **WHEN** a cell streams a response body over time and ends it normally
- **THEN** the client receives the complete body and a normal completion

#### Scenario: idle timeout closes only a silent stream

- **WHEN** `GATEWAY_PROXY_IDLE_TIMEOUT_MS` is set and a cell sends response headers then no further data for the configured interval
- **THEN** the gateway closes the client's stream
- **AND** a stream that keeps delivering data is never closed by this timeout
