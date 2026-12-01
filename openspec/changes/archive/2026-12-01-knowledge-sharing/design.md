# Design

## Context

See `proposal.md` — Why. Cells are separate server processes sharing the pod filesystem; each has `PLATFORM_DATA_DIR=/data/cells/<id>/data`. A shared directory under `/data` is reachable by all cells without a new service. The derived SQLite index is per-cell and has no `scope` column.

## Decisions

### D1 — Shared root is a configured directory, opt-in

`KNOWLEDGE_SHARED_DIR` (default unset). Unset means sharing disabled: `listSharedConcepts` returns empty, publish returns `sharing_disabled`, and every existing read is byte-identical. When set, the directory is created lazily on publish.

### D2 — Shared concepts are read by walking, not indexed

The SQLite index stays per-owner and scoped to the own bundle. Shared concepts are read by walking the shared directory (OKF parse, `visibility === "team"`). This avoids an id collision between an owner page and its team copy, and keeps attestation/digest counts owner-local. Shared search is a bounded substring/title match over that walk, merged after the owner's ranked hits.

### D3 — Read precedence is own first, shared second

`getConcept(id)` returns the owner's concept; if absent, a shared team concept with that id is returned with `scope: team`. List merges own + shared; a shared id that collides with an own id is hidden in favor of the own page (the own page is authoritative for its owner).

### D4 — Publish is a copy with provenance

`publishConcept(id, { by })` reads the own concept, writes `<shared>/<id>.md` with:
- `visibility: team`
- `generated`/`verified` preserved
- `sources` appended with `{ id: "knowledge", resource: "knowledge:<by>/<id>", title: <own title> }` (deduped)
The own file is never modified. Republish compares bytes; identical writes nothing and reports unchanged.

### D5 — Unpublish is admin-only at the route

`unpublishConcept(id)` removes `<shared>/<id>.md` after path containment checks. The route requires the caller's groups to include `platform`; the UI only shows the action when `/api/auth/me` reports admin.

### D6 — Scope is a read-model field

Own concepts carry `scope: "own"`; shared concepts `scope: "team"` and `visibility` from frontmatter. Retrieval hits carry the same. This is metadata, not access control; access is decided by which bundle is read.

### D7 — Path safety

Publish/unpublish resolve the target inside the shared root using the same normalization as bundle import; absolute paths, `..`, and symlinks are refused; writes are temp+rename.

## Risks / Trade-offs

- **Shared writes are open to any authenticated owner** → v1 product policy; deletion is admin-only. A per-team ACL is a follow-up.
- **No shared index** → shared search is linear over the shared bundle; acceptable at team scale, and it keeps the owner index authoritative.
- **Visibility is advisory within the own bundle** → a `private` page is still readable by its owner (as before); only publishing/share moves it.
- **Public publishing absent** → the front door authenticates every request; anonymous publishing needs a separate edge/static design.

## Migration Plan

1. Add `KNOWLEDGE_SHARED_DIR=/data/knowledge-shared` to the platform manifest (hostPath under `/data`).
2. Deploy; publishing creates the directory lazily.
3. Rollback: remove the env var; shared reads/publish become disabled, own bundle untouched.

## Open Questions

- Per-team ACLs and public static publication remain follow-ups.
