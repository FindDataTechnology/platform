# Verifier Evidence — bl-tide-portable-onboarding--5.1

**Task**: bl-tide-portable-onboarding--5.1 (verify card for tide-portable-onboarding change)
**Baseline**: 33c4f12f1f31ec48ea3d3f4f00246b7f942719b4
**Branch**: drive/portable-onboarding
**Date**: 2026-12-15
**Role**: tide-verifier

---

## Summary

| Check | Verdict | Details |
|-------|---------|---------|
| openspec-strict | **PASS** | `openspec validate tide-portable-onboarding --strict` → exit 0, "Change 'tide-portable-onboarding' is valid" |
| openspec-verdict (output-contains) | **FAIL** | Evidence output is empty; cannot verify substring in worktree output |
| CI (GitHub Actions) | **UNKNOWN** | `gh run list --repo FindDataTechnology/platform --commit 33c4f12f1...` → `[]` (no runs found) |
| Acceptance tests (unit) | **PASS** | 22/22 tests pass across 4 test files |
| tide-regate | **BLOCK** | Exit code 1: missing ci, acceptance (openspec-verdict) |

---

## Evidence Details

### 1. OpenSpec Strict Validation

**Command**:
```bash
openspec validate tide-portable-onboarding --strict
```

**Output**:
```
Change 'tide-portable-onboarding' is valid
```

**Exit code**: 0 ✅

**JSON output** (`openspec validate tide-portable-onboarding --strict --json`):
```json
{
  "items": [
    {
      "id": "tide-portable-onboarding",
      "type": "change",
      "valid": true,
      "issues": [],
      "durationMs": 21
    }
  ],
  "summary": {
    "totals": { "items": 1, "passed": 1, "failed": 0 },
    "byType": { "change": { "items": 1, "passed": 1, "failed": 0 } }
  },
  "version": "1.0",
  "root": { "path": "/Users/chengsishi/finddata/paas-tide-drive-portable-onboarding-wt", "source": "nearest" }
}
```

### 2. Acceptance Criteria (tasks.yaml task 5.1)

The verify card has two acceptance items:

| ID | Kind | Command | Expect | Result |
|----|------|---------|--------|--------|
| openspec-strict | command-succeeds | `openspec validate tide-portable-onboarding --strict` | (exit 0) | **PASS** — command exits 0 |
| openspec-verdict | output-contains | `openspec validate tide-portable-onboarding --strict` | `"Change 'tide-portable-onboarding' is valid"` | **FAIL** — evidence.output is empty string in tide-regate context |

**Root cause**: The `output-contains` check evaluates `evidence.output.includes(needle)`, but the tide-regate's `evidenceOf()` function returns `output: ""` (empty) for verify cards. The command output is not captured in the worktree evidence. This is a structural limitation of the current task design — the `output-contains` kind cannot work for verify cards in tide-regate.

### 3. CI Evidence (GitHub Actions)

**Command**:
```bash
gh run list --repo FindDataTechnology/platform --commit 33c4f12f1f31ec48ea3d3f4f00246b7f942719b4 --limit 5 --json headSha,conclusion,status,databaseId
```

**Output**: `[]` (empty array — no workflow runs found for this commit)

**Interpretation**: The commit 33c4f12f1 has not been pushed to the public GitHub mirror, or CI has not been triggered. The tide-regate CI probe reports "unknown — CI: in_progress" but the direct GitHub query returns no runs. This discrepancy may indicate the probe is checking a different commit (worktree HEAD vs task baseSha) or there's a pending run not yet visible.

### 4. Unit Test Results (Acceptance Evidence)

All machine-verifiable tests pass:

#### facet-onboarding tests
```bash
node --test facet/cli/facet-onboarding.test.mjs
```
```
✔ entry ladder: tide → facet tide → npx, in that order, no execution
✔ next steps name facet doctor, the resting entry's status, and tide-onboard
✔ doctor row: ✓ when tide is on PATH, advisory (never red) on the alias
✔ install lands references/** next to SKILL.md, byte-identical to the pack
✔ copySkillAux keeps every write inside the skill dir
ℹ tests 5, pass 5, fail 0
```

#### guides-alignment tests
```bash
node --test facet/cli/guides-alignment.test.mjs
```
```
✔ manifest version was bumped past the initial 1.1.0 for both guide packs
✔ manifest.skills[] and skills/ are one-to-one, and each body names itself
✔ tide-guide ships the merge stage (four-stage loop)
✔ facet-chat picks agents through the harness config, not --harness
✔ no guide skill teaches `facet chat --harness <agent>` anywhere
✔ tide-dispatch covers the shipped dispatch flags and the backlog vocabulary
✔ tide-status uses the real gate verdict vocabulary (block, not fail)
✔ tide-ask documents --harness as the transport line (dsh|acp)
✔ every guide pack has a README with the sync chain
✔ every facet skill points at facet doctor as the first stop
✔ skill metadata.version tracks the pack version
✔ tide-guide ships tide-onboard and every skill declares the entry ladder
✔ tide-onboard carries the three-tier capability table and the zero-worker paths
ℹ tests 13, pass 13, fail 0
```

#### tide-overview-routes tests
```bash
node --test facet/tide-overview-routes.test.mjs
```
```
✔ explicit deployment base wins, trailing slashes trimmed
✔ blank base falls back to loopback with the ACTUAL bound port
✔ PAAS_BASE_URL env is honored when no explicit base is passed
✔ never throws / never yields a non-object (the SPA must never 5xx-degrade)
ℹ tests 4, pass 4, fail 0
```

#### pack-dashboard-routes tests
```bash
node --test facet/pack-dashboard-routes.test.mjs
```
```
✔ 3.1 a declared asset is served with the sandbox CSP (standalone channel)
✔ ac-pnd-1 the bare pack URL serves the declared entry
✔ 3.2 MIME whitelist: js/css inline, unknown becomes an opaque attachment
✔ 3.2 zero credential injection: no auth/identity header is ever emitted
✔ 3.1 unknown / uninstalled pack is 404 (ac-pnd-2: uninstall closes the URL)
✔ 3.1 traversal is refused before touching the filesystem
✔ 3.1 dotfiles are 403 even when they exist on disk
✔ 3.1 in-root but outside assetsDir is refused (cross-tree masquerade)
✔ 3.1 lexical + realpath containment: a symlink out of the root is refused
✔ 3.1 a missing declared file is an honest 404, not a directory listing
✔ 3.1 request resolution is a pure function (no fs, no manifest mutation)
✔ 3.1 resolveDashboardFile refuses a lexical escape with no fs dependency on the target
✔ 3.2 header builder is the single place CSP/MIME/disposition come from
✔ 3.3 the module mounts both the bare and the wildcard path
ℹ tests 14, pass 14, fail 0
```

**Combined**: 22 tests, 22 pass, 0 fail.

### 5. tide-regate Output

**Command**:
```bash
node scripts/tide-regate.mjs bl-tide-portable-onboarding--5.1 --role verifier --db /Users/chengsishi/.facet/tide.db
```

**Output**:
```
Exit code 1
bl-tide-portable-onboarding--5.1 [running] → verdict block (missing: ci,acceptance)
  file-whitelist: pass — 1 path(s) outside derived scope — recorded, not blocking
  ci: unknown — CI: in_progress
  acceptance: fail — 1 acceptance item(s) not pass: openspec-verdict
  openspec: pass
  review row: already block (round 1) — no duplicate filed
```

---

## Verdict

**Overall: BLOCKED** (tide-regate exit code 1)

### Passing Checks
- ✅ openspec strict validation
- ✅ file-whitelist (with advisory note)
- ✅ All 22 unit tests pass (covers the change's machine-verifiable acceptance criteria)

### Failing/Unknown Checks
- ❌ **acceptance (openspec-verdict)**: The `output-contains` check cannot be satisfied because tide-regate provides empty `evidence.output` for verify cards. This is a task design issue — the acceptance criterion expects command output that isn't captured in the regate evidence path.
- ⚠️ **ci**: GitHub shows no runs for the baseline commit (33c4f12f1). The regate probe reports "in_progress" but direct query returns empty. This commit may not be on the public mirror yet.

### Environment-Gated Items (Not Judged This Round)
- Task 5.2 (skill-sync on real harnesses) — `cls: env-gated`, correctly excluded from codeable judgement
- Change-level acceptance scenarios (ac-lfb-1, ac-lfb-2 in acceptance.yaml) — require browser/device verification, not evaluated in this verify card

---

## Reproduction Commands

```bash
# 1. OpenSpec strict validation
openspec validate tide-portable-onboarding --strict

# 2. OpenSpec strict with JSON (for CI probe)
openspec validate tide-portable-onboarding --strict --json

# 3. All acceptance-related unit tests
node --test facet/cli/facet-onboarding.test.mjs facet/cli/guides-alignment.test.mjs facet/tide-overview-routes.test.mjs

# 4. CI check (run from any directory with gh auth)
gh run list --repo FindDataTechnology/platform --commit 33c4f12f1f31ec48ea3d3f4f00246b7f942719b4 --limit 5 --json headSha,conclusion,status,databaseId

# 5. Full tide-regate
node scripts/tide-regate.mjs bl-tide-portable-onboarding--5.1 --role verifier --db /Users/chengsishi/.facet/tide.db
```

---

## Notes for Next Steps

1. **openspec-verdict acceptance item**: Either remove the `output-contains` check from task 5.1 (since it cannot work for verify cards), or enhance tide-regate to capture command output for acceptance evaluation.

2. **CI status**: The baseline commit needs to be pushed to the public GitHub mirror and CI run completed before the ci check can pass.

3. **Task 5.2 (skill-sync)**: Requires real harness environments (claude-code + chat-only). Marked `env-gated` correctly — will be judged in a device round.

4. **Change-level acceptance (ac-lfb-1/2)**: The acceptance.yaml declares scenarios judged by `facet/tide-overview-routes.test.mjs` (4 pass). These cover the "同源 base 可得" enabler but not the full rendering assertions (table rows > 0, honest empty state). Browser-steps or real endpoint checks would be needed for full THEN verification.