# Tasks

## 1. Audience resolution and scoped reads

- [x] 1.1 Add `audience` resolution (frontmatter field, `KNOWLEDGE_DEFAULT_AUDIENCE`, open sentinel `team`) and a single `audienceAllows(audience, groups)` rule in `knowledge-store.js`.
- [x] 1.2 Thread optional `{ groups }` through `listSharedConcepts`, `getSharedConcept`, `listAllConcepts`, `getConcept`, and `searchConcepts`; a denied shared page is omitted / returns `null`.
- [x] 1.3 Pass caller groups from `server/routes/knowledge.js` (list + read + compute); non-members get the existing `404 Not found`.
- [x] 1.4 Accept `audience` on concept create/update so authors can declare it through the REST API.
- [x] 1.5 Verify: non-member list/read/search exclude a scoped shared page; member and platform admin see it; pages without `audience` stay visible to everyone.

## 2. Publish authorization

- [x] 2.1 `publishConcept(id, { by, groups })` refuses when the caller is not in the target audience and not `platform` (`publish_not_authorized`); allow members and admins.
- [x] 2.2 Publish materializes the resolved `audience` on the shared copy; provenance/idempotency unchanged.
- [x] 2.3 Route passes groups and maps `publish_not_authorized` to `403`.
- [x] 2.4 Verify: unauthorized publish rejected, member publish succeeds, admin publish succeeds.

## 3. Public read-only publication (deferred — not implemented)

- [ ] 3.1 Static publication generator producing an explicitly published snapshot separate from the live shared bundle.
- [ ] 3.2 Strip private fields and provenance internals from the published projection.
- [ ] 3.3 Edge/Caddy route for the public surface with its own health probe and cache headers.
- [ ] 3.4 Anonymous reachability decision recorded and verified (no auth cookie required).

## 4. Acceptance

- [x] 4.1 Run the affected unit files (`test-knowledge-sharing.mjs` + new ACL test) and verify green.
- [ ] 4.2 Deploy and verify a scoped page is invisible to a non-member and a non-member publish is refused live.
- [ ] 4.3 Verify the public surface end to end (blocked on section 3).

## Notes

- Section 3 is out of scope for this land: the backend ACL core is shipped and tested; the public surface remains specified but unimplemented.
- Do not archive until 3.x and the live acceptance tasks are done.
