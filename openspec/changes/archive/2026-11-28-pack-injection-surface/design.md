# Design

## Context

Measured on production cell `1da519d4c1c0bf89` (2026-11-27, 30-day window):

| Fact | Number |
|---|---|
| Deployment baseline profile | 13 MCP servers |
| Tool schemas for those servers (source bytes / 2) | ~23,000 tokens |
| Median cached prefix per turn | 37,000 tokens |
| Turns with cached prefix > 100k | 342 |
| context pressure / compaction events | 96 / 103 |
| Member profiles composed | 178 |
| Member profiles at 3–6 servers | 135 |
| Member profiles at ≥12 servers | 45 |
| Turns on a ≥12-server surface | 48.3% |
| Turns with no member profile at all | 17.7% |
| Installed packs declaring zero MCP servers | 13 of 59 |

Two populations explain the ≥12-server half: personas whose pack declares **zero** MCP servers (24 persona ids, including `company-ceo`, `if-optimizer`, `ticket-triage`), and a handful of stale profiles composed before their pack's allowlists existed (e.g. one from 11-24 with 14 servers).

## Decisions

1. **Empty and absent are different answers.** `effectiveMcpTools` currently returns `{}` both when a persona declares "no tools" and when it declares nothing at all, and `faceForPresetFromPacks` converts `{}` to `null` — which the trimmer reads as "do not narrow". The fix keeps three distinct results: `{face}` = narrow to it, `{}` = memory-only, `null` = leave the full composition. The `null` path stays because removing it would be a behaviour change for every pack that predates resource declarations.

2. **Memory is never trimmed away.** `trimServersToFace` already carries `keepMemory: true`; the empty-face path reuses that, so a role with no tools still gets its memory services.

3. **Accounting is wired, not re-implemented.** `lib/injection-surface.js` has `summarizeInjectionSurface` and `describeInjectionSurface` with tests, and `cron-runner.js` already has a place to put the facts on a turn (`injectionSurfaceFacts`). What is missing is the call at composition time and the log line. Wiring beats a new module.

4. **Alias dedupe is identity-based, not name-based.** The duplicate observed in production (`facet-market` and `facet-market-mcp` pointing at the same endpoint) can only be caught by endpoint/`serverName`, not by string similarity. Dedupe therefore keys on the resolved transport target and reports the merged names; a future rename that changes the endpoint will not be silently merged.

5. **No token estimates.** The module's existing stance — report counts and bytes, never estimated tokens — is kept. An estimated token number would be the easiest thing to optimise against and the least trustworthy.

## Risks

- A pack author who sets `resources.mcpServers: []` today gets the full surface; after this change that role loses tools. That is the intended semantic, but it can break a pack that relied on the accident. Mitigation: the change ships a scan task that enumerates installed packs with zero-MCP manifests and lists the personas whose behaviour would flip, before the empty-declaration interpretation is enforced.
- Dedupe by endpoint can merge two servers a pack intended to keep separate (same endpoint, different tool allowlists). Mitigation: merge only when the allowlists are equal; otherwise keep both and log the conflict.
- Wiring accounting into the composition path touches a hot path. Mitigation: the accounting is pure counting over already-in-hand arrays; no I/O, no DB.

## Open Questions

- Whether the 17.7% of turns with no member profile should be counted as "full surface" in the ledger or reported as a separate bucket. Deferred until the accounting is live and the real number is visible.
- Whether pack authors should be able to declare "no tools" at manifest level (affecting every persona) or only per persona. Current design is per persona; a manifest-level default is a follow-up if the per-persona version proves tedious.
