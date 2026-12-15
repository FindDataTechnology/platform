# Review — bl-tide-convergence-corrective

## Verdict: BLOCK

## Reasons

### 1. Implementation completely missing — spec Scenario 1 & 3 not satisfied
**File:** `server/tide-task-card.js:395-417` (function `buildTideContinuePrompt`)

**Evidence:** The current implementation does NOT check for `verdict.reason === "opening_only_no_deliverable"` and does NOT inject the corrective addendum. Running the change's own test shows 2/4 failures:

```
✖ opening_only_no_deliverable → continuation prompt has corrective addendum
  Expected pattern /开场白|开场|没有文件交付|无交付|0 个.*文件/i not found in actual prompt
  Actual prompt starts with: "续跑第 2 轮：上一轮没有完成交付（进度不完整，请继续）..."

✖ opening_only with deliverable:none gets corrective addendum pointing to conclusions
  Expected pattern /开场白|开场|没有文件交付|无交付|0 个.*文件/i not found
```

**Required fix per spec:** In `buildTideContinuePrompt`, when `verdict?.reason === "opening_only_no_deliverable"`, prepend a corrective addendum before the existing prompt content:
- For `deliverable: "required"`: "⚠ 上一轮只输出了开场白，没有文件交付（白名单命中 0 个文件，0 个新提交）。\n本轮要求：至少修改一个白名单文件（列出文件名），或给出完成结论。"
- For `deliverable: "none"`: Same opening-only naming, but minimum deliverable references "结论与证据" not file writes
- Other `not_converged` reasons (e.g., `ended_prematurely`) must NOT get this addendum (already passing)

### 2. Task marked complete but implementation absent
**File:** `openspec/changes/tide-convergence-corrective/tasks.md:3`

Task 1.1 is checked `[x]` but the implementation file `server/tide-task-card.js` has zero changes from baseline `b8a6bba2a`. The `git diff b8a6bba2a..HEAD -- server/tide-task-card.js` shows no output.

### 3. Tests fail without the implementation
**Command:** `node --test openspec/changes/tide-convergence-corrective/test-corrective-addendum.mjs`
**Result:** 2 pass, 2 fail (the two scenarios requiring the corrective addendum)

### 4. No CI evidence for this change
The verifier notes show `ci: unknown — CI: in_progress` and `acceptance: fail`. No public CI run has passed for this change.

## What would need to change

Only `server/tide-task-card.js` needs modification in the `buildTideContinuePrompt` function (around line 395-417) to:
1. Check `verdict?.reason === "opening_only_no_deliverable"`
2. If true, build the corrective addendum text based on `t[TASK_FIELDS.deliverable]`
3. Prepend it to the existing `lines` array before joining

## Spec compliance check

| Scenario | Spec Requirement | Test | Current Code |
|---|---|---|---|
| opening_only triggers addendum | MUST include corrective text, list whitelist, require file write | FAIL | Missing |
| ended_prematurely no addendum | MUST NOT include opening-only text | PASS | Correctly absent |
| opening_only + deliverable:none | MUST name opening-only, reference conclusions/evidence | FAIL | Missing |
| round 1 no addendum | MUST NOT appear in buildTidePrompt | PASS | Correctly absent |
