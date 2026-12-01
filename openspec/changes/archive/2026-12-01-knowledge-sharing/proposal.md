# Proposal

## Why

Knowledge is currently per-cell: an owner's bundle is private, and there is no supported way to make a page available to the team. Copying files between cells is manual and loses provenance. This is the last missing piece of the knowledge product surface.

The shared topology must not weaken cell isolation. v1 introduces one explicit shared bundle directory that all cells read, plus an explicit publish/unpublish gesture; private pages stay private unless published. Public (anonymous) publishing is deferred because the current front door authenticates every request.

## What Changes

- **Shared bundle**: a configured `KNOWLEDGE_SHARED_DIR` (default unset = sharing off). When set, every cell reads `team` concepts from it in list/search/read; own-bundle behavior is unchanged.
- **Page visibility**: frontmatter `visibility: private | team` (default `private`). A concept in the shared bundle MUST be `team`; private concepts never leave the owner's bundle.
- **Publish**: an owner can publish a concept into the shared bundle. Publishing copies the page with `visibility: team`, preserves `generated`/`verified` and adds `sources` provenance pointing at the owner's concept (`knowledge:<owner-scope>/<id>`). Republishing the same id updates the shared copy only if the published content changed; the owner's page is never modified.
- **Unpublish**: removing a shared concept requires a platform admin (existing `platform` group). Owners can publish but not delete team knowledge.
- **Retrieval scope**: list/search hits carry `scope: own | team`; a team hit is identifiable and cannot be mistaken for the owner's page.
- **Degrade-open**: without `KNOWLEDGE_SHARED_DIR`, publish returns an explicit `sharing_disabled` error and reads are byte-identical to today.

## Capabilities

### New Capabilities
- `knowledge-sharing`: shared bundle reads, visibility rule, publish/unpublish, provenance, and scope annotation.

### Modified Capabilities
- `knowledge-wiki`: concepts carry `visibility`; shared concepts are read with `team` scope.
- `knowledge-authoring`: the workspace offers publish and (admin-only) unpublish with state display.

## Impact

- **Code**: `knowledge-store.js` (shared root read/merge + publish/unpublish), a shared `visibility` helper, `server/routes/knowledge.js` publish/unpublish endpoints, `web/src/components/knowledge/KnowledgeWorkspace.tsx` actions.
- **Configuration**: `KNOWLEDGE_SHARED_DIR` (e.g. `/data/knowledge-shared`) added to the platform manifest; a missing/unwritable dir is reported, not silently ignored.
- **Security**: publish validates the target path inside the shared root, refuses symlinks, and never moves the owner's file; unpublish requires the platform admin group.
- **Out of scope**: anonymous/public publishing, per-team ACLs, shared write by non-owners.
