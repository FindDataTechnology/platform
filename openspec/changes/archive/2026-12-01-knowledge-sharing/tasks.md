# Tasks

## 1. Shared reads

- [x] 1.1 Add `visibility` to the concept read model (default `private`) and `scope: own` on own reads; verify defaults and own scope.
- [x] 1.2 Implement shared-root walking filtered to `visibility: team`, merged into list/read after own (own wins on id collision); verify sharing disabled is byte-identical behavior.
- [x] 1.3 Merge bounded shared matches into search with `scope: team`; verify a team hit is distinguishable from an own hit.
- [x] 1.4 Verify traversal/symlink paths never leave the shared root.

## 2. Publish / unpublish

- [x] 2.1 Implement `publishConcept` (copy, `visibility: team`, provenance, idempotent byte compare, atomic write) without modifying the own file; verify create/republish/unchanged.
- [x] 2.2 Implement `unpublishConcept` with containment checks; verify removal and refusal outside the root.
- [x] 2.3 Add publish and admin-only unpublish routes; verify non-admin unpublish is refused and sharing-disabled publish returns `sharing_disabled`.

## 3. Workspace

- [x] 3.1 Add publish action and admin-only unpublish with state (`team` badge, scope), and explain `sharing_disabled`; verify in the running app.
  - note: verified live after identifying the browser session was platform-test@findmail.com (not a cell-routing bug): 243 pages incl team page, publish toast shown, non-admin has no unpublish.

## 4. Acceptance

- [x] 4.1 Run the affected unit set and verify green.
- [x] 4.2 Deploy with `KNOWLEDGE_SHARED_DIR`; publish a real page, confirm team visibility + provenance, and unpublish as admin.
- [x] 4.3 Verify an owner's file is unchanged after publish and a non-admin cannot unpublish.

## Workflow follow-up

- Archive after production verification.
- Follow-ups: per-team ACLs, public static publication.
