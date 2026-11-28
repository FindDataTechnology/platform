# Tasks

## 1. Instrumentation (done)

- [x] 1.1 Satellite host starts satellites concurrently + per-satellite connect timing (shipped `sha-a600068`, 8/8 test).
- [x] 1.2 dsh-bridge phase-split logging: `child process spawned at +Xms` + `initialize ack … process-start Xms, handshake Yms`.

## 2. Measure the split on prod

- [x] 2.1 **Measured (prod, sha-b1c7eca):** `child process spawned at +11ms`, `initialize ack at +30789ms (process-start 11ms, handshake 30778ms)`, `ready in 32096ms`. **process-start = 11ms (negligible); handshake = 30.8s (100%).** The dsh child's `initialize` round-trip (profile compose + 13 HTTP MCP connects + 731-tool catalog) is the whole cost.

## 3. Attack the dominant phase (evidence-driven)

- [x] 3.1 **Measured (sha-bff6e3a): the MCP side is NOT the cost.** Per-request satellite-host timing during a cold boot: every request 2–72ms (total <200ms). So the 30.8s handshake is the dsh child's OWN profile/plugin composition (cordis loading ~64 plugin rows + activation), not MCP connects. MCP is cleared as a suspect.
- [x] 3.2 **Conclusion — upstream boundary, no our-side probe helps.** A cordis plugin-timing probe registered as a patch row loads AFTER the dsh-base bundle, so it cannot time the plugins that dominate the ~30s (they activate before our row). Catching them would need a pre-startup preload/require hook (too invasive) or a dsh change. So: the 30s is **dsh/cordis plugin-composition boot speed (upstream)**; our side has delivered the host-start speedup + the definitive diagnosis. No blind dsh-base trim (would break features without per-plugin data). Route = upstream dsh issue / upstream fix.
- [x] 3.3 N/A — process-start is 11ms (measured), not the bottleneck; node/CLI cold start needs no work.

## Workflow follow-up

- Each cut re-measures; stop when cold boot is bounded or further cuts need upstream changes (document the blocker).
