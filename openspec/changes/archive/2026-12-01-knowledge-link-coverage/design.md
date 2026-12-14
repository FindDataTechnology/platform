# Design

## Context

See `proposal.md` — Why. `knowledge_links` is built from body Markdown links in `rebuildIndex`; expansion reads body links and backlinks. Imported bodies are overwritten on re-import, so body-only links cannot be curated durably.

## Decisions

### D1 — `related` is a frontmatter edge list

`related: [id, ...]` is resolved by concept id (absolute), not by relative path. It participates in:
- `rebuildIndex` → `knowledge_links` rows (`from_id`, `to_id`, resolved);
- search expansion (union with body links/backlinks);
- the graph endpoint (already reads `knowledge_links`).

Unknown ids are stored as unresolved edges (like body links) so the audit/lint can see them.

### D2 — Importer preserves curated fields

`knowledge-import.mjs` merges a small allowlist of curated frontmatter keys (`related`, plus `visibility`) from the existing file into the regenerated frontmatter. This keeps re-imports idempotent with curated edges.

### D3 — Seed applies a related map after import

`knowledge-seed.config.json` gains `"related": { "<conceptId>": ["<id>", ...] }`. The seed validates every source and target exists before writing, preserves `generated`, and writes only when the list changes. Applying the same map twice is a no-op.

### D4 — Audit is a read-only report

`scripts/knowledge-link-audit.mjs` walks the bundle and prints:
- per-concept inbound/outbound counts and whether it is reachable from a `MOC`;
- orphan list (no inbound/outbound);
- candidate pairs sharing ≥2 title tokens, excluding existing edges.
No writes.

### D5 — Measure reachability, not link count

The eval v3 report uses the same fixtures and adds `reachableByLink` and `structuralRecall` before/after. A link set that increases links but not reachability is not a success.

### D6 — Initial curated set

Seed related edges among the knowledge capabilities and their operational docs:
`knowledge-wiki ↔ authoring ↔ health ↔ onboarding ↔ portability ↔ sharing ↔ attested`,
plus `knowledge-baseline`/seed docs where applicable. Targets must exist; the seed fails loudly otherwise.

## Risks / Trade-offs

- **Curated maps drift** → ids are validated at seed; missing ids fail loudly.
- **`related` is untyped** → it still expresses a real relationship; typed edges are future work.
- **Audit token heuristic** → suggestions are advisory; the seed map stays human-curated.
- **Eval fixtures are small** → the delta is reported, not treated as a threshold.

## Migration Plan

1. Ship the `related` indexing/preservation/seed/audit.
2. Apply the curated map to a copy, run the audit and eval v3, compare with v2.
3. Apply to production, rerun the audit; deploy only if the runtime change (indexing/expansion) is justified and tested.

## Open Questions

- Whether related edges should be directional or symmetric in a future version.
