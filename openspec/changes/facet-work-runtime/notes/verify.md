verdict: fail

# Verify: facet-work-runtime (wave backlog-1797999188711-vsp709)

- Verdict: **fail (block)** — verifier gate cannot pass while review is blocked and the branch head has no CI.
- Commands and real output (run in `/Users/chengsishi/finddata/paas-tide-pump-wt-drive-facet-work-runtime-wt` at `d626a952c1`):
  - `openspec validate facet-work-runtime --strict` → `Change 'facet-work-runtime' is valid`, rc=0.
  - `node scripts/check-product-blueprint.mjs --strict product-blueprints/facet-core.yaml` → `product-blueprints/facet-core.yaml: OK — 17 story(ies), version 35`, rc=0.
  - `node --test test/facet-work-session-executor.test.mjs facet/cli/work-commands.test.mjs test/facet-work-engine.test.mjs` → tests 36, pass 36, fail 0, rc=0.
  - fake-ACP e2e (`FACET_ROOT=$(mktemp -d) FACET_WORK_ACP_SPEC=...fake-acp-agent...` declare→run-now→ledger) → rc=0; `{"state":"committed","verdict":"pass","executor":"harness"}`; ledger `[{"task":"verify-dogfood","executor":"harness","outcome":"pass","output":"fake acp ok"}]`.
  - `node scripts/tide-regate.mjs bl-facet-work-runtime--review-verify --role verifier --db /Users/chengsishi/.facet/tide.db` → **rc=2**, `verdict unknown (missing: acceptance)`; `acceptance: unknown — 2 acceptance item(s) not pass: review-verdict-pass, verify-verdict-pass`; `ci: pass` only for branch point `fecb71ec1` (run 51241844262 head `7877baa`), not for `d626a952c1`.
- CI truth: `gh api repos/FindDataTechnology/platform/commits/d626a952c1/check-runs` → 422 `No commit found for SHA`; the branch is not on the public repo, so no CI ever judged these two commits.
- Blocking defects (reproduced): see `notes/review.md` #1-#4 (cancel→committed, cancel→run-now/resume revive, `allowed_harnesses` ignored, `up` loses `stopped` on in-flight SIGTERM).
- Unblock conditions: fix #1-#4 with negative-control tests; push branch head to a repo CI can judge for the exact sha; rerun regate with verifier role and get a pass.

## Final regate (after review-state fail)

`node scripts/tide-regate.mjs bl-facet-work-runtime--review-verify --role verifier --db /Users/chengsishi/.facet/tide.db` → **rc=1 (block)**, `verdict block (missing: acceptance)`; `acceptance: fail — 2 acceptance item(s) not pass: review-verdict-pass, verify-verdict-pass`; file-whitelist/ci/openspec/lint pass; `blocked transition skipped: not_ready`. Both ledger writes succeeded: `wave_reviews` (round 1, verdict block, reviewer tide-reviewer) and the `task.gate` event with `byRole=verifier`.
