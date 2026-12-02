# Proposal

## Why

Knowledge sharing v1 lets any authenticated owner publish to the shared bundle and only admins remove. There is no per-team access control and no public read-only surface. Before the team grows, the sharing model needs group-scoped reads and a deliberate public projection.

## What Changes

- Group ACLs for shared concepts: a page declares `audience: <group>` (or inherits a default); a caller's groups decide read visibility; non-members answer "not found".
- Publish authorization: only members of the target audience (or platform admins) may publish into that audience.
- Public read-only publication: an explicitly published snapshot/static page for anonymous readers, separate from the live shared bundle and stripped of private fields/provenance internals.
- Caddy/site route for the public surface, with its own health probe and cache.

## Capabilities

### New Capabilities
- `knowledge-sharing-acl`: audience-scoped shared reads and publish authorization.
- `knowledge-publication`: anonymous read-only publication of selected knowledge.

### Modified Capabilities
- `knowledge-sharing`: publish/unpublish honor audience and admin rules.

## Impact

- **Code**: visibility/audience resolution in `knowledge-store.js`, route authorization, a static publication generator, edge route.
- **External**: Caddy route + domain, anonymous reachability decision.
- **Out of scope**: per-page user ACLs, collaborative editing.
