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

> 2026-12-11: the two `validate_manifest.py` lines below were run while the gate still
> lived at the repo root. It now lives in this change directory, where those exact
> spellings exit 2 — the runnable equivalents and today's numbers are in the addendum
> at the end of this file.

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

---

# Addendum 2026-12-11 — the gate was not runnable, and how that is now pinned

Same worktree, baseline `0b79fed55`, no build, no commit. The change's content did not
change; what changed is that the instrument which judges the change now runs.

## The defect

After this gate moved into `openspec/changes/pack-memory-scope-runtime/`, its defaults
were still written as if it sat at the repo root:

| default | resolved to | should be |
| --- | --- | --- |
| fixture | `<change>/openspec/changes/pack-memory-scope-runtime/fixtures/…` | `<change>/fixtures/…` |
| `--repo` | `<change>` | nearest ancestor with `lib/pack-memory.js` |
| `--tide-root` | `<change>/../fleet-packs` (`openspec/changes/fleet-packs`) | `<repo>/../fleet-packs` |

So **no documented invocation ran**, from the repo root or from the change directory:
`./validate_manifest.py --profile tide` → `does not exist` (exit 2); `--self-test` →
`<change>/lib/pack-memory.js does not exist; run this from the paas repo` (exit 1);
`--discover` → `nothing to check` (exit 2). The 2026-12-10 record's numbers are not
reproducible through those spellings, and a gate that cannot be re-run is not evidence.

## The fix (one file, no rule moved)

- `find_repo_root` (`validate_manifest.py:65`): walk up from `__file__` for
  `lib/pack-memory.js`; `--repo` overrides. No path is derived from the cwd.
- `FIXTURE` (`:62`): relative to the change directory itself.
- `default_tide_root(repo)`: `<repo>/../fleet-packs`, overridable with `--tide-root`.
- `--json` now keeps its human notes on stderr, so stdout is one JSON document
  (`… --json | jq` used to fail on the "no manifest given" prose line).
- `--self-test` (`:382`) gained two arms:
  - **defaults**: the module resolves, the fixture resolves, no-argument runs return
    exactly the fixture, and a `--discover` that finds nothing names the directory it
    looked in instead of reporting a bare "nothing to check";
  - **round trip** (`:480`): `--print-declaration`'s block is fed back through the same
    bridge with `--profile tide`; 0 FAIL / 0 WARN and the per-role verdicts must be
    dispatch/steward allowed, the other four 403. `declaration_block()` (`:508`) is now
    the single builder for both the paste and the check — the printed bytes and the
    checked bytes cannot drift.

## Red arms, proved by mutation (throwaway copies under `/tmp`; the worktree was never mutated)

```
M1  lib/pack-memory.js: `authority === "private"` → `&& false`
    → FAIL a private role's shared write was not refused with write_authority_private
    → FAIL per-role verdicts came back {'tide-dispatch': True, 'tide-implementer': True}
    → FAIL the paste-ready block's per-role verdicts came back {… six True}

M2  declaration_block(): add an unknown axis key
    → FAIL --print-declaration does not pass this gate: memory_axis_unknown:
      memory.promote_after is not a memory axis (known: store, read, write, process, schema)

M3  resolveStoreHome: drop the `checkValue("store","home",…)` guard
    → FAIL an address-form store.home was not refused cleanly (5 × store_home_address_probe,
      got store_home_family_mismatch)
    → FAIL a valid tide-shaped declaration was refused: store_home_address_probe
    (and a plain `--profile tide` run over the same module: 5 fail — the per-manifest
     probe is live, not just the self-test)

M4  delete `fixtures/` from a copy of the change directory
    → FAIL the default fixture does not resolve: …/fixtures/tide-coding-roles/manifest.json

M5  remove the "nothing under <dir>" note from `--discover`
    → FAIL --discover with an empty root does not say where it looked:
      ['--discover: checking 0 manifest(s) under …/pmgate-no-such-tide-root/tide']
```

The tightening that M3 exercises is deliberate: the arm used to accept *any*
`store_home_addressed` finding, so a build that refused an address for the wrong reason
(family mismatch) would still read green. It now requires the refusal to be exactly one
`store_home_addressed`, i.e. the declaration was refused *as an address*.

## Evidence (2026-12-11, this box, Python 3.9 + node 26.13.0)

```
$ node --test openspec/changes/pack-memory-scope-runtime/tests/
ℹ tests 40  ℹ pass 40  ℹ fail 0
  store-home 12/12 · recall-scope 10/10 · write-authority 9/9 · read-face 9/9

$ node --test scripts/test-pack-memory-declaration.mjs \
    scripts/test-pack-memory-policy.mjs scripts/test-pack-memory-release-on-dissolve.mjs \
    scripts/test-memory-read-axis.mjs scripts/test-pack-memory-three-state.mjs \
    lib/pack-memory-read-policy.test.js server/fleet-context-read-policy.test.js
26 + 8 + 2 + 21 + 8 + 6 + 4 = 75  ℹ pass 75  ℹ fail 0

$ node scripts/check-memory-vocabulary-parity.mjs     # PATH=/opt/homebrew/bin first (3.14)
three implementations agree

$ G=./openspec/changes/pack-memory-scope-runtime/validate_manifest.py
$ $G                                   # the change's fixture
1 manifest(s): 0 fail, 0 warn          # exit 0
$ $G --profile tide
1 manifest(s) (profile: tide): 0 fail, 0 warn
$ $G --self-test
ok   self-test: defaults resolve, address refused, private role refused,
     declared-shared-without-rw reads none/denied, valid matrix accepted,
     --print-declaration round-trips green
$ $G --profile tide --discover
2 manifest(s) (profile: tide): 8 fail, 0 warn        # exit 1 — the roles-pack gap
$ cd openspec/changes/pack-memory-scope-runtime && ./validate_manifest.py --self-test
ok   self-test: …                                    # same answer, no --repo needed
```

Three whitelisted suites **cannot run on this box**: `scripts/test-pack-memory-landing.mjs`,
`scripts/test-pack-memory-release.mjs`, `scripts/test-pack-memory-declaration-read-face.mjs`
import `server/*` and die at `ERR_MODULE_NOT_FOUND` (`@finddatatechnology/yongyi-client`,
`cron-parser`) because this worktree has no `node_modules`. That is an uninstalled
checkout, not a red test: the 2026-12-10 record measured 93 passing across this same list
in a checkout that had them (75 + the 18 in those three files).

## What is still blocked, unchanged

Nothing in the dependency order moved: the data plane (`memory_write_page` calling
`adjudicateMemoryWrite`, the digest calling `filterRecallPages`), the roles-pack
declaration (`--print-declaration` into `../fleet-packs`), the tide/studio writers, and
the two-real-members acceptance all live outside this window. Tasks 1.1 / 2.1 / 3.1 /
3.2 / 4.1 / 4.2 / 5.1 stay unticked for the reasons recorded above; this addendum only
makes their gate re-runnable and their evidence honest.
