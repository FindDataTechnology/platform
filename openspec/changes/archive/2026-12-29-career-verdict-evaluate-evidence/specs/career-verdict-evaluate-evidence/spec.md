# career-verdict-evaluate-evidence Specification

## Purpose

career 蓝图里 us-a-verdict-evaluate 已是 ready，检查器口径下它没有挂载体 change，两条 Given/When/Then 场景也没有被任何 acceptance.yaml 声明——蓝图无法把它判成 verified。登记账只提供裁决登记与陈旧扫描，缺少「按冻结判据逐条求值、产出三态裁决、执行者自评不计入、所需数据读不到就 undecidable 并点名缺什么」的求值入口。

## ADDED Requirements

### Requirement: career 的 ready 故事 us-a-verdict-evaluate 以按冻结判据求值 CLI 的真实输出为证据源

career 蓝图的 `us-a-verdict-evaluate` SHALL 以本仓 `scripts/verdict-evaluate.mjs`（内核 `lib/verdict-evaluate.js`）的冻结判据逐条求值、三态裁决输出、执行者自评剔除与数据读不到降级为证据对象；判据 MUST 可执行（真跑 CLI，临时目录、不联网、不写用户账本），承诺未到期且无候选方声明完成仍被求值、裁决者与执行者未分离、执行者自评被计入采纳证据、无法判定未带缺失清单、数据读不到被当 pass 或 fail、判据升版改写了老承诺的求值版本时 MUST 具名报红。

#### Scenario: 承诺到期或候选方声明完成逐条求值产出三态与证据引用，执行者自评不计入，无法判定带缺失清单

- **WHEN** 运行 `node scripts/test-career-stories.mjs --story us-a-verdict-evaluate --scenario acc-a-verdict-1`
- **THEN** 退出 0：真跑 `commitment-ledger register-commitment` 登记含 4 条冻结判据的承诺后，真跑 `verdict-evaluate evaluate --now 2027-01-16T00:00:00.000Z`（到期触发）→ 每条判据产出 `state`（pass/fail/undecidable）与 `evidence[]` 引用（pass 判据 `path:deliverables/weekly.md`、fail 判据 `command:node scripts/verify.mjs`）；只带 `by=executor` 自评证据且 outcome=met 的判据为 undecidable、采纳证据为空、`excludedEvidence` 含 `executor-self-assessment`、`missing` 含 `criterion:self-reported:independent-evidence`；无 observation 的判据 undecidable 且 `missing` 含 `criterion:reference-checked:observation-missing`；整体 state=fail 且整体 evidence 不含自评条目；另一份单判据承诺在未到期但 `trigger=declared-done` + `declaredBy=candidate-li` 时求值整体 pass；未到期且无声明 → exit 1 `EVALUATE_NOT_TRIGGERED`，`verdictBy=executor` → exit 1 `EVALUATOR_IS_EXECUTOR`；`--register` 产出 `v-<12hex>` 且 `commitment-ledger read` 显示 state=fail、verdictBy、证据引用、缺失清单与冻结判据版本快照 `{deliverable-landed:1, reference-checked:1, rerun-passed:1, self-reported:1}`

#### Scenario: 所需数据读不到时该项 undecidable（不是 fail 不是 pass），缺失清单点名缺什么

- **WHEN** 运行 `node scripts/test-career-stories.mjs --story us-a-verdict-evaluate --scenario acc-a-verdict-2`
- **THEN** 退出 0：真跑 `verdict-evaluate evaluate --register`，承诺一条判据的 `dataFile` 指向存在的数据文件（outcome=met + 独立证据 → pass），另一条 `dataFile` 指向不存在的文件且同时自述 outcome=met → 该项严格的 `state=undecidable`（不是 fail 不是 pass）、采纳证据为空、`missing` 含 `criterion:deliverable-landed:data-unreadable(<路径>)` 且点名缺失文件路径与 `ENOENT`；整体 state=undecidable（不能当 pass）；入账裁决 `v-*` 的 state=undecidable 且 missing 点名读不到的数据

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs career-verdict-evaluate-evidence`
- **THEN** 2 条 dotted 场景声明 valid；`product-blueprints/career.yaml` 的 `us-a-verdict-evaluate` 的 `links.changes` 含 `career-verdict-evaluate-evidence`，且 status 仍为 ready