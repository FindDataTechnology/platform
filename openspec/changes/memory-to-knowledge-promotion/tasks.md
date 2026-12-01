# Tasks

## 1. Promotion core

- [x] 1.1 Implement memory page read through the MCP face with the caller's person token and map `forbidden_project`/`not_found` to a not-found error; verify no concept is written on failure.
- [x] 1.2 Implement type mapping (`note` → `Note`, `fact`/`experience`/`reference` → `Reference`) and provenance `memory:<path>`; verify with unit tests.
- [x] 1.3 Implement source-resource idempotency: unchanged returns the existing concept byte-identical, changed updates in place with a newer `generated.at`; verify both.
- [x] 1.4 Verify a promoted concept enters the review queue (unreviewed-agent-page) and never carries a human verification.

## 2. API and UI

- [x] 2.1 Add `POST /api/memory/promote` with person identity, 404 for unreadable/out-of-scope, 503 for memory unavailable; verify each status with the route.
- [ ] 2.2 Add the promotion action to the memory panel for L1/L2 entries with success/error toasts; verify in the running app.

## 3. Acceptance

- [x] 3.1 Run the affected unit set and verify green.
- [ ] 3.2 Deploy and verify in production: promote a real memory entry, confirm the concept id, provenance, draft/unverified state, and that the workspace opens it.
- [ ] 3.3 Verify promotion of an unreadable path writes nothing.

## Workflow follow-up

- Archive after production verification.
- Follow-ups: batch promotion, shared-scope promotion.
