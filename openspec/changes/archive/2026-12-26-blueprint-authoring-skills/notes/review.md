# Review — blueprint-authoring-skills (paas / platform-side delta) · round 4

- task: `bl-blueprint-authoring-skills--review`
- wave: `backlog-1797080419700-hpslir`
- branch: `drive/blueprint-auth` @ `cf8ea6a2776353a9301952910128049212cb1cb8` (= baseline; the change lives in the working tree, nothing committed)
- reviewer: tide-reviewer
- previous round: round 3 filed `fail`; this round re-judges every Scenario on the current tree.

verdict: pass

## What this change does

Registers the platform-side slice of `blueprint-authoring-skills` in this repo's OpenSpec: the proposer holds one read-only leaf (`blueprint_drafts_list`), the pack declaration and `TIDE_ROLE_TOOLS` must agree in both directions, and the memory duty is pinned to `fd-memory` so the second server is not mis-booked. The runtime code landed earlier in `77c69f5b3`; this change adds the delta, the scenario judges, and the evidence records. It also adds a `## MODIFIED Requirements` delta for `tide-proposer-recon` so the old "MCP 新增仅有 fetch" THEN no longer contradicts the granted leaf.

## What I actually ran (real output, not restated)

| command | output |
|---|---|
| `openspec context --json` | root = `<workspace>` |
| `openspec validate blueprint-authoring-skills --strict` | `Change 'blueprint-authoring-skills' is valid`, RC=0 |
| `node --test server/tide-topology.test.js` | `tests 29 / pass 28 / fail 1`, RC=1 (only red = `server/tide-topology.test.js:459`, see Residuals) |
| `node --test --test-name-pattern="proposer's blueprint face\|blueprint_drafts_list\|server-scoped duty\|memory duty is pinned" server/tide-topology.test.js` | `tests 5 / pass 5 / fail 0`, RC=0 |
| `node openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs` | `scenarios=6 pass=6 fail=0`, RC=0; `[R3S1] ok=true errors=0 codes=[]`; header pins `pack sha256 = 87cda3344e2f` |
| `FP_PACKS_ROOT=/tmp/definitely-no-packs node --test server/tide-topology.test.js` | `tests 29 / pass 7 / fail 16 / skipped 6` (HEAD baseline 27/7/16/4 + 2 new skips; red count does not grow) |
| `node --test scripts/test-unit-shard-coverage.mjs` | `tests 8 / pass 8 / fail 0` |
| `git -C ../fleet-packs log --oneline -1` / manifest sha256 | `eb22904…` / `87cda3344e2f` |
| `gh run list --commit cf8ea6a27…` / `gh run list --branch drive/blueprint-auth` | empty — no CI run exists for this tree (see Residuals) |
| `git log --merges cf8ea6a27..HEAD` | empty |
| `git rev-parse HEAD` | `cf8ea6a2776353a9301952910128049212cb1cb8` (= baseline) |
| `git status --porcelain` | ` M .facet-acp-sessions.json`, ` M server/tide-topology.test.js`, `?? openspec/changes/blueprint-authoring-skills/` |

The single file-level red, pasted verbatim:

```
✖ cli verbs: today's pack declares none — the gate reports the cross-repo half as pending (2.7ms)
  AssertionError [ERR_ASSERTION]: 真 pack 目前一个 cliVerbs 都没声明
  2 !== 0
      at TestContext.<anonymous> (file://<workspace>/server/tide-topology.test.js:469:10)
```

## Spec delta vs implementation, Scenario by Scenario

| Requirement / Scenario | judge (working tree) | result |
|---|---|---|
| R1 S1 只读叶在案、写面零命中 (`specs/blueprint-authoring-skills/spec.md:13-16`) | `server/tide-topology.test.js:350-385` (duty face leaf + write-face ban `:363-366` + serialized scan `:368-372`) + probe `R1S1` self-check | pass |
| R1 S2 蓝图面只开给提案岗 (`spec.md:18-21`) | same test, five-role loop asserts both `effectiveMcpTools` keys and `TIDE_ROLE_TOOLS` duty faces `:377-383`; probe `R1S2` | pass |
| R2 S1 pack 先扩 → `WIDEN` (`spec.md:27-30`) | `server/tide-topology.test.js:181-193` (code + names `tide-proposer`/`blueprint_drafts_list`) | pass |
| R2 S2 topology 先授 → `REQUIRED` (`spec.md:32-35`) | `server/tide-topology.test.js:195-207` | pass |
| R3 S1 第二 server 不被记忆义务误判 (`spec.md:41-46`) | `server/tide-topology.test.js:157-171` (asserts `blueprint-author` declared with exactly the leaf, then no `TIDE_ROLE_MCP_TOOLS_REQUIRED` naming a memory tool or blueprint) + probe `R3S1` | pass — on the live pack the validator is now `ok=true errors=0`, and the narrowed THEN names exactly the invariant the Requirement owns |
| R3 S2 记忆 server 掉工具仍判红 (`spec.md:48-51`) | `server/tide-topology.test.js:119-137` (drops `memory_query` and `memory_read_page` in turn; asserts `must keep '<tool>'`, a wording only the server-scoped branch emits) | pass |
| `tide-proposer-recon` MODIFIED S1 `工具面不超范围` (`specs/tide-proposer-recon/spec.md:13-16`) | pack test's `effective["blueprint-author"]` deepEqual leaf + serialized write-face ban; pack declares only `fd-memory` / `blueprint-author` (no browser server) | pass |
| `tide-proposer-recon` MODIFIED S2 `蓝图只读叶是唯一授权，写面仍关闭` (`specs/tide-proposer-recon/spec.md:18-21`) | `TIDE_ROLE_TOOLS["tide-proposer"]` includes the leaf and no write face (`:356-366`); `effectiveMcpTools` identity test `:331-346` proves the pack declaration equals the effective face | pass |

`openspec validate --strict` accepts the MODIFIED delta without omitting the old scenario (`工具面不超范围` kept verbatim by name). No formal spec directory was touched.

## Findings

### Should fix

1. **`design.md:22` Non-goal is now false: "不改 `server/tide-topology.js` 与它的测试"** (`design.md:22`; evidence `server/tide-topology.test.js:119,157,356-382`)
   - **What this is:** the design doc says this change does not touch the topology test file.
   - **Problem:** this change is exactly where the four new judge surfaces were added (`tasks.md` 2.4/2.7/2.8/2.9). A reader who trusts the non-goal will skip the test diff and conclude the change only registered prose; the judges that make the delta red-able look undesigned.
   - **Fix:** reword to "产品代码不改；测试面按 review 补判官（2.4/2.7/2.8/2.9）". One sentence.
   - **If we skip it:** the design document contradicts the change's own diff, and the next reviewer re-opens the same question.

2. **Stale line pointers in `design.md`** (`design.md:37,73`; actual lines today: `:181`, `:195`, `:350`, `:302`)
   - **What this is:** D2/D7 point at `:140` / `:154` / `:310` / `:297` as the scenario judges.
   - **Problem:** this change inserts ~70 lines before those tests; `:310` now lands inside `pack: effectiveMcpTools is the declared set…` (`:331`), not the read-leaf test. A reader following the pointer misidentifies which case judges which Scenario.
   - **Fix:** use the test names (stable) instead of line numbers, or refresh the numbers to `:181/:195/:350/:302`.
   - **If we skip it:** the mapping table in the design stops resolving on the exact file it describes.

### Nice to have

3. **`tasks.md:19` pointer `server/tide-topology.test.js:315-332` is stale** — the pack test now lives at `:350-386`. Same class as finding 2; one-line update.

4. **`proposal.md:31` says "本轮按 review 补一条测试"** — the change now carries four judge surfaces (2.4/2.7/2.8/2.9). Not false in the first round, understated as a description of the final diff.

No must-fix finding: the Requirement bodies and Scenarios are satisfied, the new judges are non-vacuous, and I found no wrong result, crash, security or load defect in the diff.

## Negative controls I re-ran myself (in a `/tmp` copy; workspace untouched)

`rsync` of the working tree to `/tmp/tide-review-mut/repo` reproduces `29/28/1`; then in the copy only:

| mutation | expected | actual |
|---|---|---|
| `tide-topology.js:302` `if (server === TIDE_MEMORY_SERVER)` → `if (true)` | `memory duty is pinned` red with `must keep 'memory_query'` / `'memory_read_page'` | red, both messages verbatim |
| same line → `if (false)` | `server-scoped duty` red (no `must keep` wording; only the duty-face floor remains) | red, actual shows only `must declare duty tool 'memory_query'` |
| proposer duty face + `"blueprint_save"` | `proposer's blueprint face` red naming the write face | red: `proposer duty face must not carry the write face blueprint_save` |
| reviewer duty face + `"blueprint_drafts_list"` | same test red on the five-role loop | red: `tide-reviewer duty face gained a non-memory leaf` |

Restored copy byte-identical to the workspace file (`diff -q` → identical). Workspace `git status --short server/tide-topology.js` stays empty.

Regression control: with the HEAD version of the test file (no working-tree additions) the same suite is `tests 27 / pass 26 / fail 1` — the one red is the same `:459`. The working tree adds exactly two passing cases; it adds no red.

## Residuals (recorded; not this change's contract, not used to pass it)

- **File-level red `:459`** — `cli verbs: today's pack declares none` asserts the live pack declares zero `cliVerbs`; pack `eb22904` declares `tide-dispatch` / `tide-proposer`. `git blame` puts the case at `da0ea34387` (the `merge-steward-lane` work), not this change; the platform grant already landed in baseline (`e920769a3`), and the companion green case (`cli verbs GREEN the day the pack declares the same set`) passes. Owner: the CLI-verb lane; `tasks.md` R1 records it.
- **No CI run** — gate probe says `no CI run for commit cf8ea6a27`; branch list is empty. Nothing is committed by rule, and the test file declares `workspace-only`: `workspacePresent(real)=true`, `declaresWorkspaceOnly=true`; in a public-CI-shaped tree `workspacePresent=false` and `scripts/unit-shard.mjs:180` skips the whole file. The judge therefore lives in the workspace lane, and I ran the real `validateTideTopology` against the real pack there. CI greenness for this file cannot exist on this repo's public tree by design (tasks R3/R4 record it).
- **Closed loop not closed** — `grep` finds no production importer of `validateTideTopology`; the reader is the workspace test lane, not a timed service. Recorded as R4; this change registers a contract, it does not build a runtime loop.
- **fd-memory `memory_write_page` / fleet `report_status` are not connected in this session** — the persona's page and the status slots could not be emitted, and were not faked. The executable ledger record is the `tide review-state` row filed at the end of this turn; this file is the detailed reasons.

## Four hard workspace constraints (card version)

| constraint | evidence | result |
|---|---|---|
| only the named files | ` M server/tide-topology.test.js` (named), `?? openspec/changes/blueprint-authoring-skills/` (named); ` M .facet-acp-sessions.json` is the harness-written ACP session registry (same observation as rounds 2–3; gate file-whitelist records it as "recorded, not blocking") | pass |
| no full test suite | tasks record only the single-file run, the filtered pattern, the probe, the no-pack shape and `scripts/test-unit-shard-coverage.mjs`; no full-suite artifact or log found | pass |
| main not merged | `git log --merges cf8ea6a27..HEAD` empty; HEAD equals baseline | pass |
| nothing committed | `git rev-parse HEAD` = `cf8ea6a27…`; the change directory is untracked; no new commit in the branch | pass |

## Workspace four (reviewer persona)

| constraint | evidence | result |
|---|---|---|
| criteria fire on real data, with a negative control | probe runs the real pack; R1S1 self-check; R2S1/R2S2 red inputs; four mutation controls re-run by me in `/tmp` (table above) | pass |
| verification chain reaches the real judge (not "commit is an ancestor") | I ran the real `validateTideTopology` against the live pack (`ok=true errors=0` on R3S1; 5/5 judges; probe 6/6). CI does not exist for this tree and cannot for a workspace-only file; recorded above, not claimed as CI-green | pass (judge), CI n/a (recorded) |
| closed loop has a probe and a timed reader | probe = `notes/probe-scenarios.mjs`; reader = workspace lane; no timed reader, no production importer — recorded as R4, not closed | recorded (pre-existing; not this change's deliverable) |
| data collection goes through the crawler platform, not a hand-made Job | N/A — this change has no data-collection surface | n/a |

## Ledger note

This round's stance is the `tide review-state bl-blueprint-authoring-skills--review --verdict pass` row written after this file. A pass here means: the delta's Scenarios are judged and green on real data, the code diff carries no must-fix, and the four workspace constraints hold. It does **not** claim CI greenness or a closed production loop; both are recorded as residuals above and remain the steward/verifier's gate items.
