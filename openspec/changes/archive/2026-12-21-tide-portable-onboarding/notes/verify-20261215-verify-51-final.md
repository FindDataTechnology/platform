# Verifier Evidence — bl-tide-portable-onboarding--5.1

**Card**: bl-tide-portable-onboarding--5.1 (plan task 5.1, kind=verify)
**Change**: tide-portable-onboarding
**Baseline**: 1953690c929374a771b41199f7c2614f64a8e3b3
**Branch**: drive/portable-onboarding
**Date**: 2026-12-15

---

## 1. CI Evidence (public repo)

**Command**:
```bash
gh run list --repo FindDataTechnology/platform --commit 1953690c929374a771b41199f7c2614f64a8e3b3 --limit 5 --json headSha,conclusion,status,databaseId
```

**Output**:
```
[]
```

**Verdict**: **UNKNOWN** — no CI runs exist for this commit on the public repo. The commit is not pushed to `FindDataTechnology/platform` (GitHub), so GitHub Actions has not executed. This matches historical pattern: "卡面全绿但提交不在远端 → ci unknown，不升级 PASS" (memory: tide-portable-onboarding-51-block-baseline-2a63e6b45).

---

## 2. Acceptance Evidence (real judge hits)

### 2.1 openspec validate --strict (openspec-strict + openspec-verdict)

**Command**:
```bash
openspec validate tide-portable-onboarding --strict
```

**Output**:
```
Change 'tide-portable-onboarding' is valid
```

**Exit code**: 0

**Result**: **PASS** — command succeeds and output contains the expected string `"Change 'tide-portable-onboarding' is valid"`.

### 2.2 us-local-first-board scenarios (acceptance.yaml)

**Command**:
```bash
node --test facet/tide-overview-routes.test.mjs
```

**Output**:
```
✔ explicit deployment base wins, trailing slashes trimmed (1.4935ms)
✔ blank base falls back to loopback with the ACTUAL bound port (0.218542ms)
✔ PAAS_BASE_URL env is honored when no explicit base is passed (0.068ms)
✔ never throws / never yields a non-object (the SPA must never 5xx-degrade) (0.12725ms)
ℹ tests 4
ℹ pass 4
ℹ fail 0
```

**Expected** (from acceptance.yaml): `"4 pass"`

**Result**: **PASS** — all 4 tests pass, matching the declared scenarios `ac-lfb-1` and `ac-lfb-2`.

### 2.3 Affected implementation tests (tasks 1.1, 1.2, 2.1, 2.2, 3.1, 3.2, 4.1)

**Command**:
```bash
node --test facet/cli/facet-onboarding.test.mjs facet/cli/guides-alignment.test.mjs
```

**Output**:
```
✔ entry ladder: tide → facet tide → npx, in that order, no execution (0.740125ms)
✔ next steps name facet doctor, the resting entry's status, and tide-onboard (0.205375ms)
✔ doctor row: ✓ when tide is on PATH, advisory (never red) on the alias (0.096ms)
✔ install lands references/** next to SKILL.md, byte-identical to the pack (33.1415ms)
✔ copySkillAux keeps every write inside the skill dir (2.492416ms)
✔ manifest version was bumped past the initial 1.1.0 for both guide packs (2.066875ms)
✔ manifest.skills[] and skills/ are one-to-one, and each body names itself (7.953042ms)
✔ tide-guide ships the merge stage (four-stage loop) (0.727ms)
✔ facet-chat picks agents through the harness config, not --harness (0.388375ms)
✔ no guide skill teaches `facet chat --harness <agent>` anywhere (1.606125ms)
✔ tide-dispatch covers the shipped dispatch flags and the backlog vocabulary (0.4405ms)
✔ tide-status uses the real gate verdict vocabulary (block, not fail) (0.322584ms)
✔ tide-ask documents --harness as the transport line (dsh|acp) (0.183209ms)
✔ every guide pack has a README with the sync chain (0.542541ms)
✔ every facet skill points at facet doctor as the first stop (0.399208ms)
✔ skill metadata.version tracks the pack version (0.96525ms)
✔ tide-guide ships tide-onboard and every skill declares the entry ladder (2.850167ms)
✔ tide-onboard carries the three-tier capability table and the zero-worker paths (0.504625ms)
ℹ tests 18
ℹ pass 18
ℹ fail 0
```

**Result**: **PASS** — all 18 tests pass.

---

## 3. Gate Re-judgment (tide-regate)

**Command**:
```bash
node scripts/tide-regate.mjs bl-tide-portable-onboarding--5.1 --role verifier --db /Users/chengsishi/.facet/tide.db
```

**Output**:
```
Exit code 1
bl-tide-portable-onboarding--5.1 [running] → verdict block (missing: ci,acceptance)
  file-whitelist: pass — 1 path(s) outside derived scope — recorded, not blocking
  ci: unknown — no CI run for commit 1953690c9 yet (nor for its pushed base 6690016d2)
  acceptance: fail — 1 acceptance item(s) not pass: openspec-verdict
  openspec: pass
  review row: already block (round 1) — no duplicate filed
```

**Exit code**: 1 (block)

**Analysis**:
- **file-whitelist**: PASS — all changed files within scope (1 path outside derived scope, recorded only)
- **ci**: UNKNOWN — no CI run for the commit (consistent with CI evidence above)
- **acceptance**: FAIL — mechanical failure on `openspec-verdict` (output-contains). The regate's `evidenceOf()` provides `output: ""`, so the `output-contains` check cannot match the expected string. This is a known structural limitation: "tide-regate 对 output-contains 恒判 fail（机械）— evidenceOf 喂 output:""；勿当真实断言红" (memory: tide-regate-output-contains-mechanical-fail). The real command output **does** contain the expected string (verified in 2.1).
- **openspec**: PASS — strict validation passes
- **Overall verdict**: BLOCK (exit 1) — due to missing CI run and mechanical acceptance failure

---

## 4. Per-Task Verdict

| Criterion | Verdict | Evidence |
|-----------|---------|----------|
| openspec-strict (command-succeeds) | **PASS** | `openspec validate tide-portable-onboarding --strict` → exit 0, output contains expected string |
| openspec-verdict (output-contains) | **PASS** (real) / **FAIL** (regate mechanical) | Real command output contains `"Change 'tide-portable-onboarding' is valid"`; regate mechanically fails due to empty evidence output |
| acceptance.yaml scenarios (ac-lfb-1, ac-lfb-2) | **PASS** | `node --test facet/tide-overview-routes.test.mjs` → 4 pass / 0 fail |
| CI (public repo) | **UNKNOWN** | No runs for commit 1953690c9 on FindDataTechnology/platform |
| tide-regate gate | **BLOCK** (exit 1) | Missing CI + mechanical acceptance failure |

**Overall for this verify card**: **BLOCKED** — the card's gate requires both CI and acceptance to pass. CI is unknown (not pushed to public repo), and the regate's acceptance check mechanically fails on `output-contains`. The real acceptance criteria (openspec strict + test suite) all pass.

---

## 5. Reproduction Commands

```bash
# CI check
gh run list --repo FindDataTechnology/platform --commit 1953690c929374a771b41199f7c2614f64a8e3b3 --limit 5 --json headSha,conclusion,status,databaseId

# openspec strict
openspec validate tide-portable-onboarding --strict

# acceptance tests
node --test facet/tide-overview-routes.test.mjs
node --test facet/cli/facet-onboarding.test.mjs facet/cli/guides-alignment.test.mjs

# gate re-judgment
node scripts/tide-regate.mjs bl-tide-portable-onboarding--5.1 --role verifier --db /Users/chengsishi/.facet/tide.db
```

---

## 6. Notes

- The commit 1953690c9 is not on the public GitHub repo (FindDataTechnology/platform), so CI cannot run. This is a structural prerequisite for PASS that is outside the change's control.
- The `output-contains` mechanical failure in regate is a known limitation of the evidence model for verify cards; it does not indicate a real acceptance failure.
- All real acceptance criteria (spec validation, unit tests, alignment tests) pass.
- Per memory: "tide-portable-onboarding 5.1 基线 2a63e6b45 — 卡面全绿但提交不在远端 → ci unknown，不升级 PASS" — same pattern applies here.

---

**Evidence file**: `openspec/changes/tide-portable-onboarding/notes/verify-20261215-verify-51-final.md`