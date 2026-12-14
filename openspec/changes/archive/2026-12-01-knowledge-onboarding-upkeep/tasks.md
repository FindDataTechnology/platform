# Tasks

## 1. Curated onboarding and map

- [x] 1.1 Add an explicit source-set and spec-list option to `scripts/knowledge-import.mjs`; verify an unlisted spec is skipped and reported.
- [x] 1.2 Add house-type mapping for `Runbook` and `Index` and verify an ADR maps to `Decision`, a guide to `Howto`/`Runbook`, and an unknown file imports with a tolerated type.
- [x] 1.3 Implement the deterministic `index.md` generator (group by space then type, link every concept); verify two runs are byte-identical and lint's orphan rule stops firing for linked concepts.
- [x] 1.4 Verify import idempotency: second run reports zero imports and leaves files byte-identical; a changed source updates in place with no duplicate.
- [x] 1.5 Verify import writes only inside the bundle and leaves source files unchanged (hash before/after).

## 2. Safe rename

- [x] 2.1 Implement `renameConcept(oldId, newId, { keepStub })` in the store with full link rewrite; verify inbound links, anchors, external links, and image links are handled and a colliding target is refused.
- [x] 2.2 Add the deprecated-stub option and verify stored references to the old id resolve through `superseded_by`.
- [x] 2.3 Expose the rename operation through the REST API with collision errors; verify a rename through HTTP updates backlinks and a collision returns a specific error.

## 3. Upkeep digest

- [x] 3.1 Add a `review-age` computation to `knowledge-lint.js` with a configurable threshold; verify an old unverified agent page is review debt and a currently verified page is not.
- [x] 3.2 Add the additive `knowledge_digests` run-ledger migration and verify last-successful-run semantics (failed runs do not move the baseline).
- [x] 3.3 Implement the digest computation (totals, new/changed since last successful run, orphans, unresolved, stale, review debt) and verify each count against a fixture bundle.
- [x] 3.4 Schedule the digest weekly inside the cell with an overlap guard; verify a second run during an in-flight run is skipped and recorded.
- [x] 3.5 Deliver the digest through the Mattermost webhook and verify: success records delivered=1; missing webhook or failed POST records delivered=0 with a degraded log, never success.

## 4. Workspace navigation

- [x] 4.1 Add the rename action to the workspace (confirmation, collision error, updated backlinks) and verify it against the running app.
- [x] 4.2 Add the link-graph view using `@xyflow/react`, with a documented edge bound and a list fallback; verify selecting a node opens the concept and a forced graph failure degrades to the list.
- [x] 4.3 Make the generated map and author MOC pages navigable from the workspace; verify their links open target concepts.

## 5. Dogfood and acceptance

- [x] 5.1 Run the curated import against this repository with an explicit spec list; verify the bundle has the documented selection and lint errors remain zero.
- [x] 5.2 Verify orphan warnings drop to zero (or every remaining one is explained) after `index.md` generation.
- [x] 5.3 Trigger one digest in production and verify it reaches Mattermost with real counts and a recorded run row.
- [x] 5.4 Verify the graph and rename actions in the live `/knowledge` workspace.

## Workflow follow-up

- Archive the change after review and production verification.
- Open the next phase changes: `attested-knowledge`, `memory-to-knowledge-promotion`, `knowledge-product-surface`.
