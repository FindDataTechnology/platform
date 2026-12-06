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

## 3. Public read-only publication

- [x] 3.1 Static publication generator producing an explicitly published snapshot separate from the live shared bundle. — `knowledge-publication.js` writes `<KNOWLEDGE_PUBLIC_DIR>/<id>.json`; `publishPublicConcept` is independent of `publishConcept` and `scripts/test-knowledge-publication.mjs` asserts the owner/team files are byte-unchanged. Live: health `{"ok":true,"enabled":true,"published":2}` with only explicitly published ids in the list.
- [x] 3.2 Strip private fields and provenance internals from the published projection. — projection keys are exactly `id,type,title,description,status,body`; live public GET returned `{"page":{"id":"notes/pub-accept-live-20261202-01","type":"Note","title":"Public acceptance live","description":"","status":"draft","body":"public-body-marker-live-20261202"}}` (no sources/generated/verified/audience).
- [x] 3.3 Edge/Caddy route for the public surface with its own health probe and cache headers. — no Caddy snippet is needed: the existing `platform.finddatatech.cloud` block (fd-infra-deploy/edge/Caddyfile) already reverse-proxies every path to the gateway, which serves `/api/knowledge/public/*` before the cell-proxy catch-all with `Cache-Control: public, max-age=60` and `/api/knowledge/public/health`. Live: `curl https://platform.finddatatech.cloud/api/knowledge/public/health` → 200.
- [x] 3.4 Anonymous reachability decision recorded and verified (no auth cookie required). — recorded in design.md D5; GET/HEAD only, auth.js exempts the prefix for single-process and the gateway answers it for hosted. Live (no cookie): published id 200, legal-scoped 404, private 404, unknown 404, anonymous POST 401.

## 4. Acceptance

- [x] 4.1 Run the affected unit files (`test-knowledge-sharing.mjs` + new ACL test) and verify green. — `test-knowledge-sharing.mjs` 6/6, `test-knowledge-sharing-acl.mjs` 7/7, new `test-knowledge-publication.mjs` 7/7 (20/20 together).
- [x] 4.2 Deploy and verify a scoped page is invisible to a non-member and a non-member publish is refused live. — deployed `sha-803376e`; `platform-test@findmail.com` (no `legal` group) GET of a `audience: legal` shared page → 404 Not found; that same user publishing their own `audience: legal` concept → 403 `publish_not_authorized`.
- [x] 4.3 Verify the public surface end to end (blocked on section 3). — anonymous list contained only the explicitly published concepts; public GET 200 with the stripped projection; legal/unpublished ids 404; cleanup left the public list empty.

## Notes

- Section 3 and live acceptance are shipped on image `sha-803376e` (paas branch HEAD tree), deployed through fd-infra-deploy with `KNOWLEDGE_PUBLIC_DIR=/data/knowledge-public`.
- Archive only after this change's code + openspec paths are committed; the public test concepts used for acceptance were removed afterwards.
