---
stories:
  - us-h-arbiter-rerun-verdict
---

# career 故事证据：仲裁者按判据版本复跑裁决（story-evidence 收口）

## Stories

- us-h-arbiter-rerun-verdict

## Why

career 蓝图的故事 `us-h-arbiter-rerun-verdict` 已在上一轮（pkt-021）落地实现
（`lib/verdict-rerun.js`、`scripts/verdict-rerun.mjs`、`lib/verdict-rerun.test.mjs`，并在
`scripts/test-career-stories.mjs` 有两条真跑 CLI 的场景判据），但故事没有载体 change、没有
`acceptance.yaml` 声明，`links.changes` 也为空——实时缺口扫描仍把它判为 ready 缺口，两条
Given/When/Then 场景没有可被聚合器消费的证据声明。本 change 只做 story-evidence 收口：
复核现状、运行两条已真实通过的场景判据，完成场景声明与蓝图 ↔ change 双侧登记；
不改写故事 `status`、不重复实现。

## What Changes

1. `acceptance.yaml`：2 条 dotted 场景声明（`us-h-arbiter-rerun-verdict.acc-h-arbiter-1` /
   `acc-h-arbiter-2`），target 指向 `node scripts/test-career-stories.mjs --story us-h-arbiter-rerun-verdict --scenario <id>`。
2. `specs/career-arbiter-rerun-verdict-evidence/spec.md`：两条场景可判 + 声明与蓝图双侧登记。
3. `product-blueprints/career.yaml`：为 `us-h-arbiter-rerun-verdict` 登记
   `links.changes: [career-arbiter-rerun-verdict-evidence]`，蓝图 version 21→22、追加 history v22；
   故事正文、两条验收场景与 `status: ready` 不变。

## 已有实现（本包复核，不重复改动）

- `lib/verdict-rerun.js`：`checkCriteriaIntegrity` 比对裁决快照 `criterionVersions` 与承诺当前判据版本
  （升版/新增/移除/缺定义逐条列 mismatches，不一致即 `CRITERIA_VERSION_MISMATCH` 并断言拒绝以新判据
  裁决老承诺）；`resolveFrozenCriteria` 从只追加账本取当时版本的判据定义；`rerunVerdict` 默认按冻结
  版本求值并产出 `verdictPayload`（含 `rerunOf`）与自包含 `rerunEvidence`，`criteriaSource=current`
  或显式版本与快照不符即拒绝；`rerunAndRegister` 交 `registerVerdict` 入账且同内容幂等；求值口径复用
  `lib/verdict-evaluate.js` 的 `evaluateCriterion`。
- `scripts/verdict-rerun.mjs`：`rerun` / `check` CLI；`--from-receipt` 凭账本 + 证据包独立复跑；
  版本不一致/拒绝新判据 exit 1，用法/IO 错误 exit 2。
- `lib/commitment-ledger.js`：裁决登记可选 `rerunOf`（同承诺既有裁决、拒绝跨承诺/自指/成环，纳入内容
  寻址）；读面 `projectVerdict` 投影 `rerunOf` 并派生 `reruns`，`readView` 汇总旧裁决被哪些新裁决复跑。
- `scripts/test-career-stories.mjs`：`us-h-arbiter-rerun-verdict.acc-h-arbiter-1` / `acc-h-arbiter-2`
  两条真跑 CLI 场景判据（临时目录、不联网、不写用户账本）。

## 判据口径

- `acc-h-arbiter-1`：真跑 `commitment-ledger register-commitment` 登记含 2 条判据 v1 的承诺，真跑
  `register-verdict` 登记带 `criterionVersions` 与证据的旧裁决 `v-*`；真跑 `verdict-rerun rerun
  --verdict <旧> --verdict-by arbiter-bob --observations <file> --receipt <file>` → 产出新裁决 `v-*`
  入账（`added=true`、id 不同于旧裁决）、`state=pass`、`criterionVersions` 仍为 v1、新裁决
  `record.rerunOf=旧裁决`；`commitment-ledger read` 显示旧裁决 `reruns` 含新裁决、新裁决 `rerunOf`
  指回旧裁决；证据包 `verdict-rerun-evidence/v1` 含 `verdictId`、冻结判据全文（`weekly-report@v1`）与
  观测，`rerunEvidence.reproduce.args` 含 `--from-receipt`；删掉原观测文件后，仅凭账本 + 证据包按
  `reproduce.args` 第三方独立复跑 → 同态 `state=pass`、同 id、`added=false`（幂等）；第三方换身份
  `arbiter-carol` 复跑 → 独立新裁决入账且 `rerunOf` 仍指旧裁决，读面旧裁决 `reruns` 同时列出两条复跑。
- `acc-h-arbiter-2`：真跑登记承诺（`weekly-report@v1`）与旧裁决（钉 `weekly-report:1`）；未改判据时
  `verdict-rerun check` exit 0 `consistent=true`；真跑 `commitment-ledger register-criterion` 把
  `weekly-report` 升版 v2（派发后违规改动）；再跑 `check` → exit 1、`consistent=false`、`refused=true`、
  `code=CRITERIA_VERSION_MISMATCH`、`mismatches` 含 `weekly-report` `1→2`，文案含「判据版本不一致」与
  「拒绝以新判据裁决老承诺」；`rerun --criteria current` → exit 1 `CRITERIA_VERSION_MISMATCH` 且账本
  字节不变、裁决数仍为 1（不以新判据裁决老承诺）；按冻结 v1 复跑仍可 → `state=pass`、新裁决钉
  `weekly-report:1` 且 `rerunOf=旧裁决`、报告 `criteriaCheck` 如实指出当前 v2 不一致，承诺当前判据
  版本仍为 v2（违规事实保留）。

## 诚实边界（蓝图文案 ↔ 实现口径登记）

- 蓝图场景写「复跑证据第三方可独立执行」：本实现以自包含 `verdict-rerun-evidence/v1` 证据包
  （冻结判据全文 + 观测/探针路径）加 `reproduce` 命令承载；第三方需持有共享承诺登记账本文件
  （含旧裁决与历史判据定义）与 Node 运行时；不提供中心化复跑服务、不联网、不写用户默认账本。
- 蓝图场景写「判据在派发后被改动（违规）→ 系统指出不一致并拒绝以新判据裁决老承诺」：由
  `checkCriteriaIntegrity` / `verdict-rerun check` 逐条比对快照 `criterionVersions` 与承诺当前判据
  版本（升版/新增/移除/定义缺失）指出 `CRITERIA_VERSION_MISMATCH`；求值路径默认只按冻结版本，显式
  `criteriaSource=current` 或 `--criteria current` 或显式版本与快照不符时拒绝且账本零改动。
- 复跑内核不判断观测证据内容的语义真伪（只校验可复跑引用并剔除执行者/声明人自评），也不替代外部
  探针执行。
- 本包不修改 `lib/verdict-rerun.js` / `scripts/verdict-rerun.mjs` / `lib/verdict-rerun.test.mjs` /
  `scripts/test-career-stories.mjs` 的既有实现（只复核并运行）；故事 `status` 保持 `ready`，
  不手改 verified（由 Tide gate/verdict 结算）。

## 非目标

- 不把蓝图故事状态改成 verified（由 Tide gate / story verdict 按证据判定）。
- 不重复实现复跑内核，不修改 `commitment-ledger/v1` schema，不改 `server.js` 等宿主路由文件。