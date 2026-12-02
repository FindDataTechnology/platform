# prod cold-wake measurement — 2026-12-02, `sha-c2bc0a3`

## What shipped

- gitee/main at cut time: `cf79b52b44a4523ffb49352a06b65c91d6a97927` (contains `2a7c0a3fb` one-catalog-merge fix, tool-level 401 fix, streaming-priority tier, off-snapshot test).
- Public snapshot: `github.com/FindDataTechnology/platform@c2bc0a311` stacked on `8381f95` (fast-forward, no force); image run `46867531318` success, minted `sha-c2bc0a3`, digest `sha256:553fc2311c244bce8f24200b8086e2216d2bc39efeda10a35f5c73a7aac19049`; hkccr and ccr both resolve `sha-c2bc0a3` to manifest digest `sha256:41809afc52839558be9b8a3361189872453d52b7739b7d584a4e4ae880432d19`.
- Deploy: fd-infra-deploy GitHub + Gitee `66593b72`, ArgoCD `all-services-prod` Synced at that revision; `platform`, `platform-demo`, `agent-runner-c`, `agent-runner-serving`, `facet` all on `sha-c2bc0a3` and all pods Running (`platform-86bf7f7bb-gmnsg` 3/3).
- In-pod proof: `/app/dsh-profile.js` has 2 `mergedView` hits; `/app/server/llm-guard.js:50` reads `LLM_GUARD_LAST_GOOD_SECS`; `/app/BUILD-INFO.json` `baseCommit=cf79b52b4`, `builtAt=2026-12-02T11:03:30.672Z`.

## How cold was forced

Same as the prior sample: `kill -TERM` on the cell's `server.js` PID inside `fd-prod/platform` (PID 53 then 2977), cell id `1da519d4c1c0bf89` = `sha256("aloadtree@gmail.com")[:16]`. No rollout/manifest change during the samples. The first wake was triggered by the already-open page's WS reconnect; the second by a real ego cold-open reload. The other cell (`2b043ce050ca134c`) was woken by duty-ring during the window, so the second sample is not perfectly isolated.

## Sample A — parked cell, WS reconnect

```
[wake-sub] llm-profile 20ms; credentials-store 35ms; llm-guard 4675ms;
boot-workspace 6357ms; mcp-compose 471ms; satellite-host 295ms;
mcp-write 205ms; skills-materialize 281ms; skills-patch 93ms;
presets-patch 137ms; permissions-patch 1ms
[wake] total=35941ms profile=18855ms spawn+handshake=17086ms mcp_ready_ms=17086ms
       mcp_declared=39 mcp_unreachable=14 mcp_timeout_count=0 mcp_budget_ms=1500 tiered=0 deferred=0
```

## Sample B — real ego cold-open, `aloadtree@gmail.com`

- Ego Lite reused the real logged-in session; `GET /api/auth/me` returned `aloadtree@gmail.com` with `platform-admin` both before and after reload; no fake headers/whoami.
- Page reloaded, composer waited for, prompt `请用一句话回答：1+1等于几？` submitted. User bubble `[data-testid="turn-pending"]` visible **237 ms** after the send click, with 「工作区准备中，就绪后自动发送」 immediately visible.
- The answer completed in the real UI: 「1+1等于2。」 No `网关限流` / `ECONNREFUSED 127.0.0.1:32080` in this run (that prior-run failure did not recur).

```
[wake-sub] llm-profile 18ms; credentials-store 5ms; llm-guard 4662ms;
boot-workspace 4380ms; mcp-compose 473ms; satellite-host 260ms;
mcp-write 309ms; skills-materialize 324ms; skills-patch 89ms;
presets-patch 142ms; permissions-patch 1ms
[wake] total=30090ms profile=17647ms spawn+handshake=12443ms mcp_ready_ms=12443ms
       mcp_declared=39 mcp_unreachable=8 mcp_timeout_count=0 mcp_budget_ms=1500 tiered=0 deferred=0
[wake] first_token=74150ms
```

`[llm-guard] default probe inconclusive (network_error): probe timed out after 1.5s — reusing last-good serving verdict …` → cached_last_good used (4.7s), same as before but now the largest single profile sub-segment.

## Before / after (single-cell)

| segment | prior `sha-8381f95` | this `sha-c2bc0a3` | change |
|---|---|---|---|
| `mcp-compose` | 14291 / 14687 ms | 473 / 471 ms | −96.7% |
| `profile` | 29523 / 37439 ms | 17647 / 18855 ms | −40.2% / −49.6% |
| `spawn+handshake` | 12714 / 12936 ms | 12443 / 17086 ms | roughly flat / worse (noise) |
| `total` | 42237 / 50375 ms | 30090 / 35941 ms | −28.7% both |
| `mcp_declared` / `mcp_timeout_count` | 39 / 0 | 39 / 0 | real, unchanged |
| first feedback | 82 ms | 237 ms | still immediate |
| clean answer | no (rate-limit/ECONNREFUSED) | yes (「1+1等于2。」) | fixed in this run |

## Verdict

- 15.4 done: mcp-compose is no longer the bottleneck (sub-second in both samples), total profile dropped materially.
- 9.3 stays open: 30.1s / 35.9s is not at or near the ~21s target; these are two single samples, one with a concurrent duty-ring wake on another cell.
- Next bottlenecks: `spawn+handshake` 12.4–17.1s (unchanged), `llm-guard` 4.7s (cached last-good after a 1.5s failed probe), `boot-workspace` 4.4–6.4s. The first-token 74.2s includes model/turn time after wake and is not itself a wake segment.
