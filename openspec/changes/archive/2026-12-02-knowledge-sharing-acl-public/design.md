# Design

## Context

See `proposal.md` — Why. v1 (`knowledge-sharing`) lets any authenticated owner publish to one shared bundle and lets every cell read every `visibility: team` page. There is no per-team boundary and no anonymous surface. This change adds audience-scoped reads and publish authorization, plus an explicit public read-only publication (D5).

The shared bundle is a directory walked on read (`knowledge-store.js`); the SQLite index is owner-local and has no `scope` column. Caller identity reaches the REST layer as `req.user.groups` (forward_auth `x-forwarded-groups` / logto roles), so group data is available per request without a new service.

## Decisions

### D1 — Audience is a frontmatter field with an explicit default

A concept MAY declare `audience: <group>` in frontmatter. Resolution:

- non-empty string → that group name;
- absent/invalid → `KNOWLEDGE_DEFAULT_AUDIENCE` when set, else the built-in default `team`.

`team` is the **open audience sentinel**: every authenticated caller may read it. This is exactly v1's behavior, so a bundle without `audience` fields keeps working. A deployment that wants group-scoped-by-default sets `KNOWLEDGE_DEFAULT_AUDIENCE` to its group.

`audience` travels with the page when published (the copy carries the resolved value), so a shared copy is self-describing even if the deployment default later changes.

### D2 — Caller groups decide shared reads; non-members get "not found"

`listSharedConcepts`, `getSharedConcept`, `listAllConcepts`, `getConcept`, and `searchConcepts` accept an optional `{ groups }`:

- `groups` is an array → a shared concept is readable when `audienceAllows(audience, groups)`:
  - open audience (`team`) → yes;
  - caller holds the audience group → yes;
  - caller holds the platform admin group (`platform`) → yes;
  - otherwise → no.
- `groups` omitted/not an array → trusted internal caller (CLI, MCP child, tests): no audience filtering, byte-identical to v1. REST routes ALWAYS pass `req.user?.groups ?? []`, so the external surface is fail-closed.

A denied shared page is indistinguishable from a missing one: the store returns `null` / omits it, and the existing route returns `404 Not found`. Own concepts are never affected by audience — the owner always reads their own page.

### D3 — Publish requires membership in the target audience (or admin)

`publishConcept(id, { by, groups })` resolves the target audience from the own page (D1) and calls the same `audienceAllows` rule. A caller without the group and without `platform` gets `Error("publish_not_authorized")`; the route maps that to `403`. Without a `groups` array the call is treated as a trusted internal caller (v1 behavior); the REST route always passes groups.

The publish copy sets `visibility: team` and materializes the resolved `audience` (D1) alongside the existing provenance `sources` entry. Unpublish stays platform-admin-only at the route (unchanged).

### D4 — Route wiring

`server/routes/knowledge.js` derives `groups` once per request from `req.user?.groups` and passes it to list/read/publish. `audience` is accepted on create and update so authors can declare it through the existing REST API. No new endpoint.

### D5 — Public publication is an explicit, separate JSON snapshot

`knowledge-publication.js` owns the public projection: `publicProjection(concept)`
emits only `id`, `type`, `title`, `description`, `status`, `body`, and
`publishPublicConcept(id, { groups })` (in `knowledge-store.js`) reuses the
audience ACL before writing `<KNOWLEDGE_PUBLIC_DIR>/<id>.json`. The write is
independent of `publishConcept`, so the owner's page and the team shared copy
are byte-unchanged.

The snapshot is read by two places, both anonymously:

- the cell (`server/routes/knowledge.js`) for single-process deployments;
- the gateway (`gateway/index.js`) for the hosted deployment, registered before
  the cell-proxy catch-all so no cell or session is needed.

`KNOWLEDGE_PUBLIC_DIR` unset disables publication (same degrade-open rule as
team sharing). Public reads carry `Cache-Control: public, max-age=60` and a
`/api/knowledge/public/health` probe. No Caddy change is needed: the existing
`platform.finddatatech.cloud` block already reverse-proxies every path
(including this one) to the gateway, so the edge route is the existing catch-all
with the app's auth gate exempting only GET/HEAD on this prefix. Unpublishing
stays platform-admin-only, mirroring team unpublish.

## Risks / Trade-offs

- **Missing `groups` on an internal caller bypasses the ACL.** Accepted: the REST surface is the only untrusted entry and always supplies groups; internal processes already run with the owner's authority.
- **`team` as a sentinel collides with a real group named `team`.** It would behave as open rather than scoped. Named defaults should avoid this; documented here.
- **Search indexing is owner-local**, so group filtering is applied to the shared walk only; no index migration.
- **The public snapshot is a copy, not a live view.** A later edit to the owner's page does not reach the public projection until it is published publicly again; this is the deliberate cost of keeping the public artifact separate.

## Migration Plan

1. Deploy the store + route change. Pages without `audience` stay open (v1 behavior).
2. Optionally set `KNOWLEDGE_DEFAULT_AUDIENCE` per deployment to scope new/unlabeled pages.
3. Add `audience: <group>` to pages that must be restricted; publish authorization follows automatically.
4. Rollback: revert the change; unknown `audience` keys are tolerated by OKF and ignored.

## Open Questions

- Group naming for teams (one group per team vs. per-product) is an operator decision.
- Public snapshot retention and cache invalidation belong to `knowledge-publication`.
