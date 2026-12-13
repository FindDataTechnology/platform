# Rotate the machine tokens exposed to agent children

Companion to `fix-cross-tenant-machine-credential-exposure` (task 4.1). The agent
child scrub is the code fix; these values were already readable in every cell's
dsh child `/proc/<pid>/environ` before it shipped, so treat them as leaked and
rotate them after the fix is deployed. Rotation is an ops action and does not
block the code change.

## Values to rotate

All of these are platform machine credentials (see
`lib/platform-credential-keys.js`):

| Env var | Held by | Also present as |
|---|---|---|
| `CELL_GATEWAY_SECRET` | gateway (master) | per-cell token derived by `gateway/spawner.js` |
| `BOTS_EVENTS_TOKEN` | gateway + every cell | fd-bot subscriber config |
| `BOTS_RELAY_TOKEN` | every cell | machine callers of `/api/bots/relay/*` |
| `MANDATE_VERDICT_TOKEN` | mandate door caller + verifier | |
| `FLEET_RUNNER_BRIDGE_TOKEN` | fleet runner + bridge door | |
| `INPUT_REQUEST_MCP_TOKEN` | input-request caller + door | |
| `AGENT_SERVING_REGISTRY_TOKEN` | serving registry caller + door | |
| `AGENT_RUNNER_RELAY_TOKEN` | agent runner + relay notifier | |

## Procedure (per token)

1. Generate a fresh value: `openssl rand -hex 32`.
2. Update the producer and every consumer together — the platform Deployment env
   (and the cell-spawner `baseEnv`, which inherits it) plus any external caller
   (fd-bot subscriber credential, fleet runner, input-request client). Do not
   deploy one side alone; a half-rotated pair rejects traffic.
3. `CELL_GATEWAY_SECRET` is the master: rotating it re-derives every per-cell
   token, so the gateway and all live cells must restart together (the gateway
   mints, cells verify against their injected per-cell token).
4. Rolling restart the affected workloads and confirm new pods are ready.
5. Verify the OLD value now fails: for `BOTS_EVENTS_TOKEN` a POST to
   `/api/bots/events` with the old bearer must answer 401; for
   `BOTS_RELAY_TOKEN` the old bearer must answer 401 on `/api/bots/relay/send`.

## Evidence

After rotation, record here (date, operator, which values) that the old tokens
are dead. Do not paste the values.

- [ ] `CELL_GATEWAY_SECRET` rotated
- [ ] `BOTS_EVENTS_TOKEN` rotated (platform + fd-bot)
- [ ] `BOTS_RELAY_TOKEN` rotated
- [ ] `MANDATE_VERDICT_TOKEN` rotated
- [ ] `FLEET_RUNNER_BRIDGE_TOKEN` rotated
- [ ] `INPUT_REQUEST_MCP_TOKEN` rotated
- [ ] `AGENT_SERVING_REGISTRY_TOKEN` rotated
- [ ] `AGENT_RUNNER_RELAY_TOKEN` rotated
