# Upstream issue draft — `dsh-mcp-client`: deferred/background MCP mount (tiered startup)

> **Status: DRAFT — NOT POSTED.** Prepared for `cut-cold-wake-latency` task 9.1
> (design D1). Posting is an external action and awaits owner approval.
>
> **Target:** `deepseek-ai/deepseek-harness`, package `packages/mcp/mcp-client`
> (`@deepseek-ai/dsh-mcp-client`). That repository has **Issues disabled**;
> the public feedback channel is **Discussions → Ideas** (same channel used for
> the earlier `allowedTools` proposal, discussion #9385). Post as a Discussion,
> not an issue.
>
> **Version the report is based on:** `@deepseek-ai/dsh-mcp-client@0.2.2-rc.5`.

---

## Draft body (English — this is what gets posted)

### Title

`dsh-mcp-client`: support deferred / background mount so optional MCP servers do not extend the blocking `initialize`

### Problem

Every `mcp-client` plugin instance blocks host activation on its own handshake.
`apply()` starts the connection and then `await connection.ready` (0.2.2-rc.5,
`lib/index.js` ~1499); `connection.ready` settles only after `resolve` →
transport connect → `tools/list` sync (`lib/index.js` ~1048, mirrored in
`lib/types/connection.js` ~275). Loading N servers therefore costs roughly the
sum of N handshakes, and the host cannot become ready until the slowest loaded
server has either connected or failed.

Concretely, on a host that composes ~15–41 stdio/HTTP MCP servers we measure:

| servers loaded | time until host `initialize` completes |
|---|---|
| 15 | ~32.1 s |
| 20 | ~38.4 s |
| 41 | ~64.0 s |

(≈1.6–2.1 s per server, effectively serial.) A single unreachable remote server
used to push the whole activation to minutes because the only available knob
was the host-wide 30 s handshake timeout plus reconnect backoff.

We already mitigate the **tail** by writing a per-entry `startupTimeoutMs`
(3000 ms) into every loader entry, which is exactly the right shape — a timed-out
server becomes "unavailable, reconnect in background" and no longer blocks the
host forever. But `startupTimeoutMs` only bounds a bad server; it does not
remove the per-server serial cost for **healthy** servers, which is what
dominates our cold-start budget.

### What we need

A first-class way to declare that a server is **not part of the blocking
startup set**, so the host can become ready after a small core set connects and
the remaining servers mount in the background, becoming available when their
handshake completes — without restarting the host or re-handshaking the core.

Two shapes would both solve it; we have no strong preference:

1. **Per-entry config** on `StdioConfig` / `StreamableHttpConfig`, e.g.
   ```ts
   /** Do not block host activation on this server's first handshake.
    *  The plugin still starts immediately; tools register on connect. */
   deferStartup?: boolean;
   ```
   `apply()` would skip `await connection.ready` for such entries (still
   respecting `failOnStartupError: true` if the caller explicitly opted in).

2. **A manager/reload surface** to start (or attach) plugin instances after the
   host is ready, without disposing/recreating the already-connected ones —
   i.e. incremental composition rather than a full `restart`.

Semantics we would expect (either shape):

- A deferred server that connects later publishes its tools through the normal
  `tools/list_changed`/sync path with no host restart.
- A deferred server that fails keeps the existing reconnect behavior and never
  fails host activation (unless `failOnStartupError: true`).
- The status handle (`connectionStatusOf(fiber)`) still reports the transition
  (`connecting` → `connected` / `reconnecting`), so downstream UIs can show
  "tools arriving".

### Secondary ask: structured startup outcome

`startupTimeoutMs` today surfaces a timeout only as free text: the failure is
passed to `scheduleReconnect(diagnostic(error, 'startup'))`, so
`McpConnectionStatus.lastError` contains a message like `… startup timed out`
but there is **no structured field** distinguishing "timed out at startup" from
"crashed", "auth failed", or "tool sync failed". Downstream platforms end up
string-matching log lines to build a `mcp_timeout_count` metric.

If in scope, please consider adding a machine-readable outcome to the status
shape, e.g. `{ state: 'reconnecting', lastError, lastErrorKind: 'startup-timeout' | 'connect' | 'list' | ... }`,
or a boolean `timedOut` on the failure transition. This also pairs naturally
with the deferred-mount feature: background mounts make per-server startup
outcomes the primary signal a caller needs.

### Secondary ask: per-server stdio stderr

`createTransport()` constructs `StdioClientTransport` without a `stderr`
option (`lib/index.js` ~113), so a stdio child's stderr is inherited by the host
process and cannot be attributed to a server. When a server is slow or dies at
startup, callers cannot tell *why* without tapping transport internals. A
per-server stderr hook (callback or bounded ring buffer, redacted through the
same `redactSecrets` path as diagnostics) would make timeout classification
truthful.

### Repro

1. Compose a host with N ≥ 15 `dsh-mcp-client` entries, all reachable.
2. Time from process start to completed `initialize`.
3. Observe time scales ~linearly with N (our numbers above).
4. Add one unreachable remote server: without `startupTimeoutMs` the host
   activation is dragged to the host-wide timeout + reconnect ladder.

### Workaround we use today

- Write `startupTimeoutMs: 3000` into every generated loader entry (bounds the
  tail; a timed-out server falls into the existing reconnect path).
- For runtime add/remove of servers, restart the whole host — which re-runs a
  full handshake for every server, the exact cost this request would remove.

### Non-goals

- We are not asking for parallel handshakes as the only answer; deferred mount
  is sufficient for our UX even if the core set still handshakes serially.
- We are not asking for a new transport or tool-naming scheme.

---

## Internal notes (not to be posted)

- Change: `openspec/changes/cut-cold-wake-latency` — design D1 ("tiering 不做，
  登记为上游需求"), task 9.1. The change deliberately implements only
  `startupTimeoutMs` (E1) and records tiering as this upstream ask.
- Our side of the workaround lives in `dsh-profile.js` `toMcpClientEntry()`
  (writes `startupTimeoutMs`, default 3000 ms, `MCP_STARTUP_TIMEOUT_MS`).
- Verified against `node_modules/@deepseek-ai/dsh-mcp-client@0.2.2-rc.5`:
  `Config` zod union at `lib/index.js:1434+`; `startupTimeoutMs` schema at
  `:1442`/`:1454`; budget applied at `:1048` and `lib/types/connection.js:275`;
  `apply()` awaits `connection.ready` at `:1499`; `createTransport()` stdio
  without `stderr` at `:113`.
- Posting target: Discussion (Ideas) in `deepseek-ai/deepseek-harness`.
  Do not post without explicit owner approval.
