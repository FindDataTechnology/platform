# Seed the mirror-only workflows before pushing a snapshot

## Why

Three times now (2026-10-11, 2026-11-11, 2026-11-13) a public snapshot was pushed to the image mirror and
`scs001/platform-image-verify` **lost its publish workflow**. Each time the symptom was the same and looked like
something else: `git push --force` succeeds, runs appear, `image-build-check` goes green, and no image tag is ever
produced — because the only workflow that publishes had just been deleted from the target tree.

The cause is structural, not carelessness. `scripts/make-public-snapshot.mjs` deliberately excludes
`.github/workflows/image-publish.yml` (it names internal hkccr/ccr topology). That exclusion is right for the
open-source release repository — but the *same tree* is force-pushed to a second destination, the image mirror, which
needs exactly that file. One tree, two destinations, one exclusion list: the destination that needs the file receives
a tree that cannot contain it, and a force push turns "absent from the snapshot" into "deleted on the target".

Memory did not fix this. The recurrence on 2026-11-13 was *made of memory*: I checked that the snapshot lacked the
file and concluded — backwards — that the mirror's copy would therefore survive.

## What changes

A small companion step, `scripts/seed-mirror-workflows.mjs <dist-dir>`, that copies the mirror-only workflows from the
repo into the snapshot tree before the push, and **asserts** the result:

- Every file on the mirror-only list is copied from the repo; a missing source is an error (naming the path), not a
  silent skip.
- After copying, each destination is re-read and compared; a file that is absent afterwards is an error.
- Idempotent: a destination that already matches byte-for-byte is left untouched, so a second run produces no diff.
- Exit 0 only when every listed workflow is present and identical; exit 1 otherwise, with the paths named.

`make-public-snapshot.mjs`'s closing hint names the seeding step, so the documented flow and the tool agree.

## What this is not

- Not a change to what the *open-source* release contains: the snapshot tree still omits the file, and
  `assert ✓ openspec/changes/ absent` style guarantees are untouched. Seeding happens between "snapshot ready" and
  "push", on the destination that requires it.
- Not a new disclosure: `image-publish.yml` has been public in that mirror repository since 2026-10. The fix moves the
  step from memory to a command; it does not widen who can read the file.
