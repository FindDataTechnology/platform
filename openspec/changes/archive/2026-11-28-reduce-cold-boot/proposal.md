# Proposal

## Why

Cell cold boot (`spawn generation=0 → ready generation=1`) measures **~15–20s** on prod. It gates
the first turn after a reap, a pod roll, or a restart. Root-cause work so far (`dsh-cold-boot...`
notes): it is **multi-factor**, not one slow server — cordis mounts plugin rows with `Promise.all`
and `dsh-mcp-client.apply` awaits each `connection.ready`, so boot is the max across 13 HTTP MCP
connects + the dsh child's own profile compose + a 731-tool description overlay. The first cut
(**already shipped `sha-a600068`**) made the per-cell satellite host start its ~13 stdio satellites
**concurrently** (was a serial `for…await`, ~13×~5s) and added per-satellite connect timing
(each ~4–7s, uniform — no single slow server).

End-to-end is still ~20s, so the next step needs the ~20s split into phases to find the dominant
one. This change adds that split and then attacks the winner.

## What Changes

- **Phase-split cold-boot logging** in `dsh-bridge` (`+Xms child process spawned` and
  `initialize ack … process-start Xms, handshake Yms`) — the handshake covers the child's profile
  compose + MCP connect + tool catalog; process-start covers node + CLI boot.
- **Then optimize the dominant phase** (evidence-driven): if handshake dominates, the levers are
  per-server connect cost / fewer servers / the 731-tool overlay; if process-start dominates, the
  fix is elsewhere. The satellite-host concurrency (already shipped) is the host-start half.
- `skip_specs: true` — instrumentation + perf, no behavior contract changes.

**Non-goals:** not lowering `CELL_IDLE_REAP_SECS` (cold boot is too costly to reap more
aggressively — separate measured decision); not changing the MCP supply model.

## Impact

- Code: `dsh-bridge.js` (phase logs); the eventual dominant-phase fix (TBD by measurement).
- Verification: the phase logs on a prod cold boot; existing `container-startup-budget` spec's
  "startup cost is a measured number" is honored by these logs.
- Deploy: same image chain (snapshot → image-publish → platform-core bump → ArgoCD).
