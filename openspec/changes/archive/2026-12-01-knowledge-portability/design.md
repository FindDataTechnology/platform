# Design

## Context

See `proposal.md` — Why. Knowledge files live under `PLATFORM_DATA_DIR/knowledge/`; the store already writes atomically and rebuilds the index. There is no archive codec in the repo, and no new dependency is justified for a tar container.

## Decisions

### D1 — Minimal ustar + gzip, deterministic

`knowledge-bundle-io.js` implements a small ustar writer/reader (512-byte headers, checksum, 512-byte padding) and uses `node:zlib` gzip. Export sorts entries by path, sets mtime 0, mode 0644, so two exports of an unchanged bundle are byte-identical.

### D2 — Validation happens before any write

The reader rejects absolute paths, `..` segments, symlinks, non-`.md` entries, and entries outside the bundle. Caps: 50 MB compressed, 5,000 entries, 10 MB per file. Reserved `index.md`/`log.md` are skipped (the map is regenerated).

### D3 — Conflict policy is pre-computed

For each entry, compare with an existing file:
- absent → import;
- identical bytes → skip;
- different bytes → fail the whole import unless `mode=overwrite`.

Nothing is written during this pass. A single refusal means zero writes.

### D4 — Apply atomically, then reindex once

After pre-validation, write each file with temp+rename, then rebuild the index and regenerate `index.md` once. The report is returned whether the import succeeded or refused.

### D5 — REST transport is a raw gzip body

`GET /api/knowledge/export` returns `application/gzip` with a filename. `POST /api/knowledge/import?mode=skip|overwrite` mounts `express.raw({ type: "application/gzip", limit })` on that route only. Owner authentication is the cell's existing gate; this change adds no new identity model.

### D6 — UI uses the same endpoints

Export triggers a download via `fetch` + object URL; import reads the picked file as bytes, POSTs it, and shows the report. The concept list refreshes on success.

## Risks / Trade-offs

- **Homegrown tar** → tested with round-trip and malformed archives; ustar is simple enough. A future switch to a library would not change the API.
- **Whole-import refusal** → one divergent id blocks a large import; explicit `overwrite` is the escape hatch, and the report names the id. This is deliberate: silent partial merges are worse.
- **Large bundles** → caps bound memory; over-cap is a named refusal.
- **Visibility/sharing not addressed** → deferred to a separate shared-topology decision; export is owner-scoped today.

## Migration Plan

1. Ship the codec + endpoints + UI.
2. No schema or data migration.
3. Rollback: remove the routes/UI; exported archives remain plain Markdown.

## Open Questions

- Whether overwrite should support a dry-run diff report; not needed for v1.
