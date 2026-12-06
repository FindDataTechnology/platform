# Tasks

## 1. Fixtures and harness

- [x] 1.1 Add `lang` to every question and English variants for existing expected ids; verify per-language counts and that all expected ids exist.
- [x] 1.2 Add structural diagnostics (reachableByLink, expanded, expansionRank) per question; verify a known reachable-but-unhit case is reported.
- [x] 1.3 Report overall + per-language metrics and write a v2 JSON report; verify two runs are identical.

## 2. Expansion scoring

- [x] 2.1 Score expansions by query-term overlap and remove the flat penalty; verify an irrelevant expansion never displaces a relevant direct hit.
- [x] 2.2 Add `KNOWLEDGE_EXPANSION_SLOTS` (default 0) and compare slots=0 vs 1 in the report; verify default behavior is unchanged.
- [x] 2.3 Decide from the measured delta whether slots=1 becomes default; record the decision in the baseline, do not silently flip it.

## 3. Baseline v2

- [x] 3.1 Append v2 to `docs/knowledge-baseline.md` with v1/v2 metrics per language and the structural diagnostics summary.
- [x] 3.2 Run the harness on a fresh production snapshot and record the result.

## 4. Acceptance

- [x] 4.1 Run the affected unit set and verify green.
- [x] 4.2 Deploy the ranking change only if the measured delta justifies it; otherwise keep the harness/diagnostics and document why.
- [x] 4.3 Verify the production search still returns direct hits unchanged when expansion slots=0.

## Workflow follow-up

- Archive after verification.
- Remaining proposals: `knowledge-daas-attested`, `knowledge-sharing-acl-public`, `knowledge-authoring-ops`.
