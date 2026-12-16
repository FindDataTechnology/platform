# Review: openspec-change-metadata

verdict: pass

**Change ID**: bl-openspec-change-metadata--review
**Baseline**: c2afbd6ee2bd5ed8d71f7c1d3c9558de5b97269e
**Branch**: drive/openspec-change-metadata
**Reviewer**: tide-reviewer
**Date**: 2026-12-16

## What this change does

The change improves the tide gate's openspec validation probe
(`server/tide-gate-probes.js::openspecVerdict`) to detect when
`openspec validate --strict` fails with an ERROR issue whose `path` is
`.openspec.yaml` (missing `schema`, or malformed `created`) and return a
specific "missing metadata" reason instead of the raw CLI error. `created`
missing alone is NOT reported as metadata error (CLI treats it as optional).

## Spec contract (specs/tide-gate-openspec-metadata/spec.md)

1. **S1 Missing schema** — `.openspec.yaml` with only `skip_specs: true` (no `schema`) →
   `{ status: "fail", reason: "缺少或无效的元数据字段：schema — 请在 .openspec.yaml 中补全后重试" }`
2. **S2 Missing created is not a metadata error** — `schema: spec-driven` without `created` → CLI treats `created` as optional, no `.openspec.yaml` ERROR, probe returns normal delta verdict
3. **S3 Invalid created format** — `skip_specs: true` + malformed `created` →
   `{ status: "fail", reason: "缺少或无效的元数据字段：created (YYYY-MM-DD 格式) — 请在 .openspec.yaml 中补全后重试" }`
4. **S4 Valid metadata passes** — `schema` + `created` → normal delta validation

## Delivery location

交付不在本分支（drive/openspec-change-metadata @ c2afbd6ee），交付在
lane 分支 `drive/openspec-chang`，交付链：
- `582bb3321` — spec delta + design
- `9fef50147` — implementation + tests
- `aaf27c3ed` — spec revised per real CLI semantics + delete unreachable branch + restore 3 regression tests

## Findings (reviewer re-verified 2026-12-16)

### 1. S1 Missing schema — PASS
- Implementation: `extractMetadataReason` regex `/schema:\s*Invalid input: expected string, received undefined/i` → returns "schema"
- Test: `openspecVerdict: missing schema in metadata → fail with the spec's exact reason naming schema` → PASS
- Output matches spec THEN verbatim.

### 2. S2 Missing created is NOT metadata error — PASS
- Implementation: `created` is optional; CLI with `schema: spec-driven` (no `created`) emits no `.openspec.yaml` ERROR. Only `created must be YYYY-MM-DD format` triggers the metadata branch.
- Test: `openspecVerdict: missing created alone is NOT a metadata error` → PASS (assertDoesNotMatch 元数据, assertMatch No deltas found)

### 3. S3 Invalid created format — PASS
- Implementation: regex `/created must be YYYY-MM-DD format/i` → returns "created (YYYY-MM-DD 格式)"
- Test: `openspecVerdict: invalid created format in metadata` → PASS
- Output matches spec THEN verbatim.

### 4. S4 Valid metadata — PASS
- Test: `openspecVerdict: valid metadata + spec content errors → fail with spec content reason (not metadata)` → PASS
- `openspec validate openspec-change-metadata --strict` → `valid`, rc=0

### 5. Mutation negative control — PASS
- Kill `metaIssues.length > 0` → `false` → 3/18 red (S1, S3, multiple issues), S2/S4 stay green.
- Restores to 18/18. Proves metadata branch is the real mechanism.

### 6. Unit tests — PASS
```
cd <delivery worktree at aaf27c3ed>
node --test server/tide-gate-probes.test.js
→ tests 18, pass 18, fail 0  rc=0
```

### 7. Change contract — PASS
```
openspec validate openspec-change-metadata --strict
→ Change 'openspec-change-metadata' is valid  rc=0
```

## Four constraints
- Only named files: delivery 6 files all within change dir + server/{tide-gate-probes.js,test.js} ✓
- Not merged to main: delivery commits on lane branch only ✓
- No commit by reviewer: only notes/ updated ✓
- Tests: 18/18 green, mutation 3/18 red, S2/S4 stable ✓

## Vocabulary
Gate messages are internal technical copy. 正名集合 (change/gate/openspec/probe/metadata) no _Avoid_ anti-names. ✓

## CI
Structural no-run: commit `aaf27c3ed` not in public repo (gitee-only lane). CI unknown is a verify-stage concern, not a review-stage blocker.

## Verdict
PASS — all four dimensions satisfied. Spec 4/4 scenarios implemented and tested. Mutation proves mechanism is real. No must-fix findings.