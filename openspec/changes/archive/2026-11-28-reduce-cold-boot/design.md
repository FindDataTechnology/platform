# Design

## Context

Cold boot ~20s, multi-factor. Measured: satellite host connects ~13 satellites each ~4–7s
(concurrent now, so host start ≈ max ≈ 5–7s) — that is the HOST start, done in `server.js` before
the dsh child spawns. The dsh child's own boot (`client.initialize`) is separate and still ~20s.

## Decisions

### D1 — Phase-split logging in dsh-bridge

Log `+Xms child process spawned` after `client.start()`, and `initialize ack at +Xms
(process-start Xms, handshake Yms)` on the successful `client.initialize`. This splits:
- **process-start**: node + dsh CLI boot to "child process up".
- **handshake**: `initialize` round-trip = child profile compose + 13 HTTP MCP connects + 731-tool
  catalog.

The dominant phase decides the next fix. No behavior change; logs only.

### D2 — Optimize the dominant phase by evidence, not guess

If handshake dominates (expected — MCP connect + tool catalog): candidates are the 731-tool
description overlay cost, per-endpoint HTTP MCP initialize/tools-list latency on the satellite
host, or trimming servers. If process-start dominates: node/CLI cold start (bundling, preload). The
call is made from the measured split, one lever at a time, each re-measured.

## Risks

- **[Instrumentation noise]** adding two logs per spawn is negligible.
- **[Wrong lever]** without the split we would guess; the split makes the next change evidence-driven.

## Migration

Ship the logs with the next image; read the first prod cold boot; implement the dominant-phase fix
in a follow-up cut. Rollback = early return of the previous image.
