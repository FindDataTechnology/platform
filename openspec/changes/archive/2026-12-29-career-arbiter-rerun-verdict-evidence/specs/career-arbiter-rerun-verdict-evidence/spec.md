# career-arbiter-rerun-verdict-evidence Specification

## Purpose

career 蓝图里 us-h-arbiter-rerun-verdict 已是 ready，实现（`lib/verdict-rerun.js`、`scripts/verdict-rerun.mjs`、
`lib/verdict-rerun.test.mjs` 与 `scripts/test-career-stories.mjs` 两条场景判据）已在上一轮落地，但故事没有载体
change、没有 `acceptance.yaml` 场景声明、`links.changes` 为空——检查器口径下它是没有证据载体的缺口，两条
Given/When/Then 场景无法变成可被聚合器消费的证据。本 change 以两条真跑 CLI 的场景判据为证据源完成声明与双侧登记。

## ADDED Requirements

### Requirement: career 的 ready 故事 us-h-arbiter-rerun-verdict 以按判据版本复跑裁决 CLI 的真实输出为证据源

career 蓝图的 `us-h-arbiter-rerun-verdict` SHALL 以本仓 `scripts/verdict-rerun.mjs`（内核 `lib/verdict-rerun.js`）
按历史裁决钉住的判据版本复跑、新裁决入账并关联旧裁决、自包含复跑证据包供第三方独立执行的输出为证据对象；判据 MUST
可执行（真跑 CLI，临时目录、不联网、不写用户账本），复跑未产生新裁决入账或未与旧裁决关联、复跑证据包不自包含、
删掉原观测后第三方不能仅凭账本 + 证据包独立执行、判据派发后被改动却未指出判据版本不一致、或以新判据裁决老承诺未
被拒绝时 MUST 具名报红。

#### Scenario: 按历史判据版本复跑产生新裁决入账并关联旧裁决，复跑证据第三方可独立执行

- **WHEN** 运行 `node scripts/test-career-stories.mjs --story us-h-arbiter-rerun-verdict --scenario acc-h-arbiter-1`
- **THEN** 退出 0：真跑 `commitment-ledger register-commitment` 登记含 2 条判据 v1 的承诺，真跑 `register-verdict`
  登记带 `criterionVersions` 与证据的旧裁决 `v-*`；真跑 `verdict-rerun rerun --verdict <旧> --verdict-by arbiter-bob
  --observations <file> --receipt <file>` → 新裁决 `v-*` 入账（`added=true`、id 不同于旧裁决）、`state=pass`、
  `criterionVersions` 仍为 v1、新裁决 `record.rerunOf=旧裁决`；`commitment-ledger read` 显示旧裁决 `reruns` 含新裁决、
  新裁决 `rerunOf` 指回旧裁决；证据包 `verdict-rerun-evidence/v1` 含 `verdictId`、冻结判据全文（`weekly-report@v1`）
  与观测，`rerunEvidence.reproduce.args` 含 `--from-receipt`；删掉原观测文件后，仅凭账本 + 证据包按 `reproduce.args`
  第三方独立复跑 → 同态 `state=pass`、同 id、`added=false`（幂等）；第三方换身份 `arbiter-carol` 复跑 → 独立新裁决
  入账且 `rerunOf` 仍指旧裁决，读面旧裁决 `reruns` 同时列出两条复跑

#### Scenario: 判据在派发后被改动时指出判据版本不一致并拒绝以新判据裁决老承诺

- **WHEN** 运行 `node scripts/test-career-stories.mjs --story us-h-arbiter-rerun-verdict --scenario acc-h-arbiter-2`
- **THEN** 退出 0：真跑登记承诺（`weekly-report@v1`）与旧裁决（钉 `weekly-report:1`），未改判据时
  `verdict-rerun check` exit 0 `consistent=true`；真跑 `commitment-ledger register-criterion` 把 `weekly-report`
  升版 v2（派发后违规改动）后，`check` → exit 1、`consistent=false`、`refused=true`、`code=CRITERIA_VERSION_MISMATCH`、
  `mismatches` 含 `weekly-report` `1→2`，文案含「判据版本不一致」与「拒绝以新判据裁决老承诺」；`rerun --criteria current`
  → exit 1 `CRITERIA_VERSION_MISMATCH` 且账本字节不变、裁决数仍为 1；按冻结 v1 复跑仍可 → `state=pass`、新裁决钉
  `weekly-report:1` 且 `rerunOf=旧裁决`、报告 `criteriaCheck` 如实指出当前 v2 不一致，承诺当前判据版本仍为 v2

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs career-arbiter-rerun-verdict-evidence`
- **THEN** 2 条 dotted 场景声明 valid；`product-blueprints/career.yaml` 的 `us-h-arbiter-rerun-verdict` 的
  `links.changes` 含 `career-arbiter-rerun-verdict-evidence`，且 status 仍为 ready