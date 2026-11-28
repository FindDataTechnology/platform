# Tasks

## 1. Instrumentation (done)

- [x] 1.1 Satellite host starts satellites concurrently + per-satellite connect timing (shipped `sha-a600068`, 8/8 test).
- [x] 1.2 dsh-bridge phase-split logging: `child process spawned at +Xms` + `initialize ack … process-start Xms, handshake Yms`.

## 2. Measure the split on prod

- [x] 2.1 **Measured (prod, sha-b1c7eca):** `child process spawned at +11ms`, `initialize ack at +30789ms (process-start 11ms, handshake 30778ms)`, `ready in 32096ms`. **process-start = 11ms (negligible); handshake = 30.8s (100%).** The dsh child's `initialize` round-trip (profile compose + 13 HTTP MCP connects + 731-tool catalog) is the whole cost.

## 3. Attack the dominant phase (evidence-driven)

- [ ] 3.1 If handshake dominates: measure per-endpoint HTTP MCP connect + the 731-tool overlay; pick the lever (overlay cost / per-server / trim) and implement one, re-measure.
- [ ] 3.2 If process-start dominates: investigate node/CLI cold start (bundle/preload).

## Workflow follow-up

- Each cut re-measures; stop when cold boot is bounded or further cuts need upstream changes (document the blocker).
