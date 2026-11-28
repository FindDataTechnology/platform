# Tasks

## 1. Instrumentation (done)

- [x] 1.1 Satellite host starts satellites concurrently + per-satellite connect timing (shipped `sha-a600068`, 8/8 test).
- [x] 1.2 dsh-bridge phase-split logging: `child process spawned at +Xms` + `initialize ack … process-start Xms, handshake Yms`.

## 2. Measure the split on prod

- [ ] 2.1 Read a prod cold boot's `process-start` vs `handshake` from the two new lines; identify the dominant phase.

## 3. Attack the dominant phase (evidence-driven)

- [ ] 3.1 If handshake dominates: measure per-endpoint HTTP MCP connect + the 731-tool overlay; pick the lever (overlay cost / per-server / trim) and implement one, re-measure.
- [ ] 3.2 If process-start dominates: investigate node/CLI cold start (bundle/preload).

## Workflow follow-up

- Each cut re-measures; stop when cold boot is bounded or further cuts need upstream changes (document the blocker).
