# pack-memory-scope-runtime — implementation record (2026-12-10, paas worktree)

Baseline `67c5e38`, branch `tide/consume4`. No build, no commit.

## What this wave could touch, and why it decides the shape

The wave's file window is `pack-memory.js` + `validate_manifest.py` + this change
directory. That window contains paas's **declaration and read-face** layer and
nothing of the **data plane**: the MCP write tool and the recall digest live in
`../fd-memory`, the wave ledger in tide's SQLite, the blueprint projection in
Blueprint Studio. So the change was implemented as what this repo actually owns —
the decision functions every other layer must call — and the data-plane halves
were left unticked instead of being claimed.

That is also why two of the ticked tasks are the two whose acceptance is entirely
inside this repo (2.2, 5.2), and why 1.2's judge note was rewritten: `legacy` is an
**enforcement** state, so it lands in `enforced`, not in `effective`; `effective`
keeps answering "what did the chain resolve to". Collapsing the two would be the
defect D4 exists to prevent, and `scripts/test-pack-memory-three-state.mjs:59`
already pins it that way.

## Delivered

| file | what | where |
| --- | --- | --- |
| `lib/pack-memory.js` | `resolveStoreHome` — home → project under the token's root, family mismatch and every address form refused | `:806` |
| | `filterRecallPages` — three scopes, per-page `source`, unknown origin dropped, `off` injects nothing and deletes nothing | `:943` |
| | `adjudicateMemoryWrite` — `authority=private` / grant-narrowed / legacy / fail-closed, 403 with the read face's three columns | `:1034` |
| | `deniedSubkeysForGrant` — grant → `deniedBy` for the row builder | `:1127` |
| | `SCOPE_RUNTIME_SUBKEYS` — the set a **wired** caller passes; never a default | `:1144` |
| | `describeMemoryScope` — rows + store + write verdict + `inForce` / `heldBack` | `:1180` |
| `validate_manifest.py` | memory-scope gate: validates a manifest, probes the boundaries, renders per-role `declared / effective / enforced`, `--profile tide` matrix, `--print-declaration`, `--self-test` | `:443 main`, bridge `:77` |
| `openspec/.../fixtures/tide-coding-roles/manifest.json` | the declaration 4.1 asks for, as a runnable target state | — |
| `openspec/.../tests/*.test.js` | 40 assertions across store / recall / write / read-face | — |

No memory rule is implemented in Python: the gate reads manifests, hands every
question to the module through `node`, and renders. A Python copy of
`fleet / member / person` would be the fourth implementation of the same words.

## Evidence

```
$ node --test openspec/changes/pack-memory-scope-runtime/tests/
ℹ tests 40
ℹ pass 40
ℹ fail 0

$ node --test scripts/test-pack-memory-declaration.mjs scripts/test-pack-memory-policy.mjs \
    scripts/test-pack-memory-landing.mjs scripts/test-pack-memory-release.mjs \
    scripts/test-pack-memory-release-on-dissolve.mjs scripts/test-memory-read-axis.mjs \
    scripts/test-pack-memory-three-state.mjs scripts/test-pack-memory-declaration-read-face.mjs \
    lib/pack-memory-read-policy.test.js server/fleet-context-read-policy.test.js
ℹ tests 93
ℹ pass 93
ℹ fail 0

$ ./validate_manifest.py --profile tide
1 manifest(s) (profile: tide): 0 fail, 0 warn

$ ./validate_manifest.py --self-test
ok   self-test: address refused, private role refused, declared-shared-without-rw reads none/denied, valid matrix accepted

$ ./validate_manifest.py --profile tide --discover      # the real tide tree
2 manifest(s) (profile: tide): 8 fail, 0 warn           # exit 1 — names the roles-pack gap

$ PATH=/opt/homebrew/bin:$PATH node scripts/check-memory-vocabulary-parity.mjs
three implementations agree
```

The parity gate needs Python ≥ 3.11 for the sibling `fd-agent-graph`; this box's
`/usr/bin/python3` is 3.9, so the run above puts Homebrew's 3.12 first. With 3.9 it
reports two `python probe failed` divergences — an interpreter problem, not a
vocabulary one, and it reproduces at the baseline.

**Known red, not ours**: `scripts/test-pack-memory-noop.mjs` fails
`every pre-existing manifest validates identically before and after the wiring`.
Proved pre-existing by stashing only `lib/pack-memory.js`
(`git stash push -- lib/pack-memory.js`, baseline hash `b632478c…`) and re-running:
the same single test fails. Restored, hash `d05de3de…`.

## The out-of-repo half (BLOCKED items)

`../fleet-packs/tide/tide-coding-fleet/manifest.json:229` already carries the four
axes and passes the gate. `../fleet-packs/tide/tide-coding-roles/manifest.json:51`
declares six agents with a persona and resources and **no memory block at all**, so
tasks 4.1's per-role authority does not exist yet:

```
FAIL memory_not_declared      : the pack declares no memory block
FAIL profile_pack_mismatch    : memory.store.home must resolve to "member" (got "fleet")
FAIL profile_role_authority   : tide-dispatch: … must be literally "shared" (declared null)
FAIL profile_role_authority   : tide-implementer: … must be literally "private" (declared null)
… (6 roles)
```

The patch is one paste: `./validate_manifest.py --profile tide --print-declaration`.
That file is in another repository, outside this wave's window — recorded here
rather than edited.

Remaining data-plane work, in dependency order:

1. fd-memory `memory_write_page` calls (or ports) `adjudicateMemoryWrite`; three
   write cases, 403 body carrying `authority=private`.
2. fd-memory recall calls `filterRecallPages` with the pair from `resolveStoreHome`;
   three scopes over a real store where both sides have pages.
3. MCP + recall wired → tasks 3.1 / 3.2 / 2.1 / 1.1 can be ticked; their 403 and
   rows then come from the running system, not from the gate.
4. tide opens a wave into `d/<pack>/shared` and the studio projects
   `tide/blueprint/<id>` with a `ledger_ref` → 4.2.
5. Two real members (A shared, B private) → 5.1.

## Where the tests live, and what to do about it

`openspec/changes/.../tests/` is inside the window; `lib/*.test.js` is not, so these
40 assertions do not ride the unit shards yet. When the window widens, move them to
`lib/pack-memory-scope-runtime.test.js` (the shard discovery globs `lib/*.test.js`
automatically — `scripts/unit-shard.mjs`), and add `validate_manifest.py --self-test`
to whichever lane runs manifest gates. Nothing in the module depends on being tested
from where it is today.

## Deliberate non-changes

- `EXECUTED_MEMORY_SUBKEYS` was **not** widened: `executed` stays "which code reads
  it here", and `store.home` / `write.authority` still report `false` until the data
  plane ships. `tests/read-face.test.js` fails if anyone quietly widens it.
- No manifest outside this repo was edited, no pack was migrated, no old page was
  rewritten (D6).
- `memoryRows`'s default `enforcedBy` is unchanged (measured set), so an unwired
  caller keeps seeing `unverified` rather than a rule nobody applies.
