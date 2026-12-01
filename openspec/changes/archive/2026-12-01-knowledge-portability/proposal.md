# Proposal

## Why

The knowledge bundle is plain Markdown by design, but there is no supported way to take it out or bring one in. A team cannot back up, migrate, or hand a bundle to another deployment without copying files by hand — and a hand copy can lose the bundle layout, carry a stray path, or silently overwrite existing knowledge.

This change makes the bundle portable: a one-action export produces a deterministic archive, and an import adds concepts with path validation, conflict policy, and a report. It deliberately stops short of sharing between cells; that topology is a separate decision (proposed as `knowledge-sharing`).

## What Changes

- **Export**: `GET /api/knowledge/export` streams a `.tar.gz` of the bundle's Markdown files (concept + map), deterministic order and metadata, excluding the derived index is not necessary but `index.md` is regenerated on import.
- **Import**: `POST /api/knowledge/import` accepts a `.tar.gz`, validates every path (relative, `.md`, inside the bundle, reserved names handled), enforces size/count caps, and writes concepts under an explicit conflict policy.
- **Conflict policy**: default `skip` (existing id with identical bytes is skipped; differing bytes refuse the import with a report unless `mode=overwrite`). Overwrite is explicit, never implicit.
- **Import report**: files imported, skipped, refused, with reasons. A refused import writes nothing.
- **Workspace actions**: export downloads the archive; import picks a file and shows the report.
- **No visibility/sharing fields in this change**: `visibility` and cross-cell shared bundles need the shared-topology decision and are proposed separately.

## Capabilities

### New Capabilities
- `knowledge-portability`: deterministic bundle export, validated import, conflict policy, and import reporting.

### Modified Capabilities
- `knowledge-authoring`: the workspace offers export and import actions with their results.

## Impact

- **Code**: new `knowledge-bundle-io.js` (tar.gz encode/decode + path validation), `server/routes/knowledge.js` export/import endpoints (raw body), `web/src/components/knowledge/KnowledgeWorkspace.tsx` actions, `packages/core/src/api/knowledge-api.ts`.
- **Dependencies**: none new; `node:zlib` gzip and a minimal tar codec.
- **Security**: import refuses absolute paths, `..`, non-Markdown entries, and oversized archives; no tar entry can escape the bundle.
- **Out of scope**: shared/team bundle topology, per-page visibility enforcement, public publishing.
