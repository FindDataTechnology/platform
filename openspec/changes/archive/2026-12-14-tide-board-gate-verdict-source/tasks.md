# 任务：tide-board-gate-verdict-source

- [x] 1.1 gatesFromLedger 读 wave_reviews（block 压过 lane pass；RANK 收窄到同源）+ board 行双面字段 — **verify**: 先红用例（review block + gate pass → board block）；真数据 career 转 block；全 pass change 不变
  - 验证（红→绿，同一 harness）：临时台账 `task.gate_settled pass`@01:13:06Z + `wave_reviews block`@01:12:27Z → 基线 `gate.verdict=pass` / board story `ready`；改后 `gateVerdict=pass, reviewVerdict=block, verdict=block` / story `blocked`（判词带审核理由）。harness 为 `/tmp/redcheck-gate-source.mjs`、`/tmp/regress-gate-source.mjs`（本卡白名单只含两个源文件，回归用例未入库——见实施报告）
  - 验证：`node --test scripts/test-tide-blueprint-trace.mjs` → 2/2 pass；`node --test scripts/tide-blueprint.test.mjs` → 6/6；`node --test lib/story-verdict.test.js` → 18/18；`node --test lib/story-evidence-decl.test.js` → 8/8；`node --test scripts/test-task-flow-board.mjs` → 31/31；`openspec validate tide-board-gate-verdict-source --strict` → valid
  - 真数据：`node scripts/tide-blueprint.mjs board` → career 三条故事 `ready → blocked`（`career-wave1-compat-entry` gate=pass / review=block，判词含 M1/M2）；44 行里只 5 行变（3 条 career verdict 变 + 2 条 tide-dashboard 多 `rev=pass`），其余 verdict 不变
