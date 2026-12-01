# Proposal

## Why

The knowledge wiki shipped with a complete loop — authoring, trust tiers, structure-aware retrieval, lint — but production holds only two test pages, one orphan and one unresolved link. Capability without content is not a knowledge base: the first iteration must put real material in, make it navigable, and keep it from rotting without anyone remembering to open the health view.

The import CLI and the lint engine already exist. What is missing is the policy and the automation around them: which docs belong in the bundle, how a concept id changes safely, how `index.md` becomes a maintained map rather than a hand-written file, and who gets told when the bundle decays.

## What Changes

- **Curated onboarding**: an import command selects a documented subset of a repository's prose (`docs/`, `docs/adr/`, `CONTEXT.md`, and explicitly listed `openspec/specs`), maps it to house types, and records the source path. Import is idempotent; unchanged sources are byte-identical.
- **Generated `index.md` MOC**: a deterministic generator writes `index.md` as a progressive-disclosure map grouped by space and type, linking every concept. The file is reserved (not a concept) and is regenerated, not hand-edited; author notes go in non-reserved map pages.
- **Concept id rename**: renaming a concept moves the file and rewrites every inbound and outbound Markdown link in the bundle, preserving external links and anchors. The old id MAY leave a deprecated stub with `superseded_by` so stored references continue to resolve.
- **House-type calibration**: add the types the dogfood import needs (`Runbook`, `Index`), keeping the type field open for unknown imports.
- **Scheduled upkeep**: a weekly knowledge digest runs the existing lint and reports concept count, new/changed pages since last run, orphans, unresolved links, stale pages, and pages awaiting human review beyond an age threshold. Delivery is through the existing alert channel (Mattermost webhook); missing configuration is a reported degraded state, not a silent skip.
- **Workspace navigation**: the `/knowledge` workspace gains a rename action and a link-graph / MOC view derived from the existing link index, with a safe fallback to the list when the graph cannot render.
- **No new store**: the bundle, index, trust, and lint engines are unchanged except for the rename operation and `index.md` generation.

## Capabilities

### New Capabilities
- `knowledge-onboarding`: curated repo-to-bundle import, house-type mapping, idempotency, source provenance, and generated `index.md` maps.
- `knowledge-upkeep`: scheduled health digest, review-age reporting, alert-channel delivery, and degraded-state semantics.

### Modified Capabilities
- `knowledge-wiki`: concept ids can be renamed with link rewriting; `index.md` is a generated reserved map with defined regeneration behavior.
- `knowledge-authoring`: the workspace offers rename and a link-graph/MOC view alongside the existing editor.

## Impact

- **Code**: `scripts/knowledge-import.mjs` (curation + index generation), `knowledge-store.js` (rename + link rewrite), `knowledge-lint.js` (review-age rule, map coverage), `server/routes/knowledge.js` (rename endpoint), `server/cron.js` or a dedicated scheduled task (weekly digest), `web/src/components/knowledge/KnowledgeWorkspace.tsx` (rename, graph view).
- **Dependencies**: the graph view reuses the existing `@xyflow/react` dependency; no new dependency.
- **Storage**: no schema change required for rename or index generation; the lint digest needs a small run-ledger (last run time and counts) so "new since last run" is honest. If the existing cron ledger is unsuitable, one additive table.
- **Configuration**: a Mattermost webhook env var already used by alerts; absence degrades the digest to a logged report.
- **Out of scope**: Attested Computation, 永忆 promotion, shared team bundles, export/publish — separate changes.
