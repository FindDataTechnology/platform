# Tasks

## 1. Archive codec

- [x] 1.1 Implement deterministic ustar+gzip encode/decode; verify round-trip and that two exports of an unchanged bundle are byte-identical.
- [x] 1.2 Implement entry validation and caps (absolute/`..`/non-md/symlink/oversize); verify a traversal archive is refused with no writes.
- [x] 1.3 Implement the import conflict pre-pass and apply: identical skip, divergent refuse by default, overwrite explicit; verify a refusal leaves the bundle byte-identical.

## 2. API

- [x] 2.1 Add `GET /api/knowledge/export` returning the archive with a filename; verify the bytes round-trip through import.
- [x] 2.2 Add `POST /api/knowledge/import` with raw gzip body and mode; verify the report and that a successful import is searchable immediately (index + map rebuilt).

## 3. Workspace

- [x] 3.1 Add export and import actions with the report and list refresh; verify a valid import and a refused import in the running app.

## 4. Acceptance

- [x] 4.1 Run the affected unit set and verify green.
- [x] 4.2 Deploy and verify in production: export a bundle, import it back (skip/identical), and confirm counts + search.
- [x] 4.3 Verify a refused import (divergent id without overwrite) changes nothing.

## Workflow follow-up

- Archive after production verification.
- Follow-ups: shared/team bundle topology, per-page visibility, public publishing.
