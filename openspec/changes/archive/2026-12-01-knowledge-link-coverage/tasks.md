# Tasks

## 1. Related edges

- [x] 1.1 Add `related` to the concept read model and index it as edges in `rebuildIndex`; verify graph/link rows include them and unresolved ids are reported.
- [x] 1.2 Include `related` in one-hop search expansion; verify an expansion via related is labelled as structural.
- [x] 1.3 Add lint for unresolved related ids and verify a warning (not an error) is produced.

## 2. Import and seed preservation

- [x] 2.1 Preserve `related` (and `visibility`) when the importer regenerates a concept; verify re-import keeps the curated list.
- [x] 2.2 Add the `related` map to the seed config/script with id validation and idempotency; verify unknown targets fail before writing and a second run changes nothing.

## 3. Audit and measurement

- [x] 3.1 Implement `scripts/knowledge-link-audit.mjs` (counts, MOC reachability, orphans, candidate pairs) and verify it writes nothing.
- [x] 3.2 Apply the initial curated related set and rerun the eval v3; record reachableByLink/structuralRecall before/after in the baseline.

## 4. Acceptance

- [x] 4.1 Run the affected unit set and verify green.
- [~] 4.2 Apply the curated map to the production bundle and verify audit counts/search behavior.
  - skipped: measured reachability delta is 0 (`reachableByLink` 5/52, `expanded` 0), so the runtime/map was not pushed; documented in baseline v3 (`docs/knowledge-baseline.md`).
- [x] 4.3 Deploy only if the measured reachability delta justifies the runtime change; otherwise document why.

## Workflow follow-up

- Archive after verification.
- Remaining proposals: daas attested, ACL/public, authoring-ops.
