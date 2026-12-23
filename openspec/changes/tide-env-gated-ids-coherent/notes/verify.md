# Review + verify — bl-tide-env-gated-ids-coherent--review-verify

- verdict: **fail**
- byRole: reviewer+verifier (combined judge card, 2026-12-23)
- wave: backlog-1798039357567-lpuyw4
- baseline: 31b4043c65f1da8a81ccc1c9c825c1683765b2dd (branch `drive/env-gated-ids-coherent`, work is UNCOMMITTED in the worktree)
- diff: `scripts/tide-run-backlog.mjs` (+81/−), `scripts/test-tide-env-gated-ids.mjs` (rewritten), `.facet-acp-sessions.json` (session bookkeeping)

## checks

- file-whitelist: pass — recorded, not blocking
- openspec strict: pass — `openspec validate tide-env-gated-ids-coherent --strict` → `Change 'tide-env-gated-ids-coherent' is valid`
- task 1.1 criterion `node --test scripts/test-tide-env-gated-ids.mjs`: pass — 8/8
  - negative control: same test file against HEAD tree (`git archive HEAD` → /tmp/negctl) → **red**,
    `SyntaxError: The requested module './tide-run-backlog.mjs' does not provide an export named 'planAcceptanceIdsOf'`
- task 1.1 criterion `node --test server/tide-task-plan.test.js`: pass — 57/57 (tasks.yaml note says 54/54, stale)
- task 1.2 criterion `node --test lib/wave-ledger.test.js`: pass — 33/33, but **zero** `env_gated_pending`
  assertions in that file (`grep -c env_gated_pending lib/wave-ledger.test.js` → 0), and the accept branch
  already exists at HEAD (`lib/wave-ledger.js:2304`) → the criterion is identical before and after ⇒ no
  discriminating power on the behaviour it names.
- card 2.1 acceptance `node scripts/tide-regate.mjs bl-task-conversation-surface--4.1 --role verifier --merged gitee/main --db ~/.facet/tide.db --dry-run`:
  exit 0, output:
  `bl-task-conversation-surface--4.1 [done] → verdict block (missing: ci,openspec) / ci: unknown — CI: in_progress / acceptance: pass / openspec: fail — archived entry 2026-12-16-task-conversation-surface is invalid`
  — that is a control on an archived change; it names neither this change nor this diff.

## spec delta vs real gate (the blocking part)

Reproduced with the shipped functions (`planTaskClassOf` + `runTideGate`), task `bl-demo--5.2`,
`cls: env-gated`, acceptance `[{all-pass-a},{all-pass-b}]`, ci/openspec probes = pass:

- **Scenario "全 pass 的 env-gated 卡不再被降级为 pending"**: all-pass → `verdict: "unknown"`,
  `acceptance.status: "unknown"` (`"acceptance carries only environment-gated criteria — nothing codeable
  to judge this round"`), `envGatedPending.count: 0`. Delta says the verdict should be `pass`. **Unmet.**
- **Scenario "真 fail 仍判 block"**: one acceptance `fail` → `verdict: "unknown"`, not `block`. **Unmet.**

Cause: `planTaskClassOf` (`scripts/tide-run-backlog.mjs:4088-4092`) puts every acceptance id of an
env-gated card into `envGated` and leaves `codeable: []`; `server/tide-gate.js:529-533` then always takes
the only-env branch, which hard-codes `unknown` regardless of the items' real status. That branch is not
touched by this change. `env_gated_pending` becomes reachable only when the card carries at least one
non-env acceptance item (measured: env-gated implement card + one story-scenario item → `env_gated_pending`,
pending `["second-entry-answers"]`) — i.e. never for a pure env-gated card such as
`edge-entry-multi-live` 3.1 / `edge-caddy-boot-order` 3.1.

## reproduce

```bash
cd /Users/chengsishi/finddata/paas-tide-pump-wt-drive-env-gated-ids-coherent-wt
node --input-type=module -e '
import { planTaskClassOf } from "./scripts/tide-run-backlog.mjs";
import { runTideGate } from "./server/tide-gate.js";
const spec={id:"5.2",kind:"verify",cls:"env-gated",acceptance:[{id:"a",kind:"command-succeeds"},{id:"b",kind:"command-succeeds"}]};
const taskClass=planTaskClassOf(spec);
const g=(st)=>runTideGate({task:{taskId:"bl-demo--5.2",changeId:"demo",fileWhitelist:["scripts/"],taskClass,acceptance:spec.acceptance},
 evidence:{changedFiles:["scripts/x.mjs"],exitCode:0},
 probes:{ci:()=>({status:"pass"}),acceptance:async()=>st,openspecValidate:()=>({status:"pass"})}});
console.log((await g([{id:"a",status:"pass"},{id:"b",status:"pass"}])).verdict); // unknown  (delta: pass)
console.log((await g([{id:"a",status:"pass"},{id:"b",status:"fail"}])).verdict); // unknown  (delta: block)
'
```
