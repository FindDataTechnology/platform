---
stories:
  - us-h-recruiter-decide-bid
---

# career 故事证据：招聘方审议价书与试作并结构化拍板

## Stories

- us-h-recruiter-decide-bid

## Why

career 蓝图里 `us-h-recruiter-decide-bid` 已是 ready，检查器口径下它没有挂任何活跃/已归档载体 change，两条 Given/When/Then 场景也没有被任何 `acceptance.yaml` 声明——蓝图无法把它判成 verified，story gap 扫描持续把它当无载体故事。

本仓已具备承诺登记账（`lib/commitment-ledger.js`：冻结判据版本、在险额、期限、裁决三态、陈旧扫描），但没有「招聘方把候选方的竞价、试作结果与证据摆在一张卡上，用结构化卡片拍板并留痕、过期裁决标陈旧且不可作为接受依据」的入口。本 change 把它落成可跑内核 + CLI + 场景探针：

- `lib/bid-review.js`（纯函数、零 IO）：
  - `buildReviewCard(input, opts)`：读竞价书 `bid`、承诺登记账 `ledger`（及可选履约记录 `fulfillments`），在内存账本上做一次陈旧扫描（不写回原账本），生成审阅卡 `bid-review-card/v1`（内容寻址 id `brc-<sha12>`）：
    - 卡片顶层展示 `commitmentId`、`criteriaVersion`/`criterionVersions`（承诺当前冻结的 判据→版本 映射，键排序）+ `criteriaVersionLabel`、`atRisk`、`deadline`、`commitment`（deliver/refuse/criteria/期限/在险额）、`candidate`、`bid`（竞价金额/币种/备注/提交时间/声明判据版本）、`trial`（试作是否交付/状态/交付物/证据数/陈旧标记）。
    - 证据归一 `evidence[]`：竞价书证据 + 试作交付物证据，可复跑锚 = 命令 `command` | 路径 `path` | 裁决 id `verdictId`；自述（仅 ref/note）标 `reproducible=false` 不计入 `usableEvidenceCount`；引用账本裁决的条目核对裁决状态，陈旧裁决标 `stale=true` + `standing="stale"` + `staleReasons` + `requiresReevidence=true` + `usableForAcceptance=false` 且不计入可复跑证据。
    - 历史履约引用归一 `history[]`（`bid.history`/`bid.references`）：支持引用裁决 `v-*`、履约记录 `fr-*`（`fulfillments` 输入）与内联对象；审阅时按与登记账同口径标陈旧（到期 `expired(...)`、判据升版/新增/移除 `criterion_bumped(...)`、既有 stale 标记），输出 `standing`（current/stale/unknown）、`usableForAcceptance`、`requiresReevidence`；陈旧引用统一汇总进 `staleCitations` 并记阻断项（`STALE_HISTORY_CITED` / `STALE_EVIDENCE_CITED`）。
    - 阻断项 `blockers[]`：`NO_TRIAL_RESULT`、`TRIAL_NOT_DELIVERED`、`TRIAL_COMMITMENT_MISMATCH`、`STALE_TRIAL_RESULT`、`CRITERIA_VERSION_MISMATCH`、`NO_REPRODUCIBLE_EVIDENCE`、`STALE_HISTORY_CITED`、`STALE_EVIDENCE_CITED`、`EVIDENCE_VERDICT_NOT_FOUND`、`HISTORY_RECORD_NOT_FOUND`、`TRIAL_RECORD_NOT_FOUND`；`canAccept = blockers.length === 0`；三形作答固定 `answers = ["accept","reject","need_more_info"]` + `answerLabels = {accept:"接受", reject:"拒绝", need_more_info:"需补充"}`。
  - `normalizeDecisionForm(raw)`：三形归一（`accept`/`接受`、`reject`/`拒绝`、`need_more_info`/`needs_more_info`/`need-more-info`/`需补充`）；其余自由文本（如「行吧」「ok」）一律 `INVALID_DECISION` 拒收。
  - `recordBidDecision(store, card, input, opts)`：三形结构化拍板 + append-only 留痕账 `bid-decisions/v1`；记录 `bd-<sha12>` 内容寻址（含 `cardId`、`commitmentId`、`decision`、`answerLabel`、`by`、`note`、`decidedAt`、`criteriaVersion`、`atRisk`、`deadline`、`evidence` 快照、`staleCitations`）；同内容重复提交幂等返回原记录（`added:false`，保留原 `decidedAt`）；`accept` 在卡片有阻断项或任一陈旧引用时被拒（`STALE_ACCEPTANCE_BLOCKED` / `ACCEPT_BLOCKED`，不落账），`reject` / `need_more_info` 可作答并留痕。
  - `readDecisionView(store, opts)`：按承诺/卡片过滤 + 三形计数（`decisions`/`accept`/`reject`/`need_more_info`）。
- `scripts/bid-review.mjs`：CLI `card` / `decide` / `read`；默认账本 `~/.career/commitment-ledger.json`（`COMMITMENT_LEDGER_FILE` 可覆写）与拍板留痕账 `~/.career/bid-decisions.json`（`BID_DECISIONS_FILE` 可覆写）；原子写、幂等不重写；`--json` 机器面 + 人读面；退出码 0 成功 / 1 拒绝（三形非法、接受被阻断、校验失败）/ 2 用法或 IO 错误。
- `lib/bid-review.test.mjs`：8 条单测（卡片展示与三形作答、口头「行吧」拒收、幂等留痕、缺试作/未交付/版本不一致/无可复跑证据阻断接受、过期裁决/判据升版/过期履约记录标陈旧且接受被拒、未知引用阻断、CLI 端到端）。
- `scripts/test-career-stories.mjs`：新增 `us-h-recruiter-decide-bid.acc-h-bid-1` / `acc-h-bid-2` 两条真跑 CLI 的场景判据（真跑 commitment-ledger 与 bid-review CLI；临时目录、不联网、不写用户账本；竞价书按约定结构携带试作结果）。

缺的是 change 侧的场景声明与蓝图侧 `links.changes` 双侧登记。

## What Changes

1. `acceptance.yaml`：2 条 dotted 场景声明（`us-h-recruiter-decide-bid.acc-h-bid-1` / `acc-h-bid-2`），target 指向 `node scripts/test-career-stories.mjs --story us-h-recruiter-decide-bid --scenario <id>`。
2. `specs/career-recruiter-decide-bid-evidence/spec.md`：本 change 的能力增量（两条场景可判 + 声明与蓝图双侧登记）。
3. `lib/bid-review.js`、`scripts/bid-review.mjs`、`lib/bid-review.test.mjs`：审阅卡 + 三形结构化拍板留痕 + 陈旧引用标陈旧/阻断接受的内核、CLI 与单测。
4. `scripts/test-career-stories.mjs`：两条场景判据（真跑 CLI，临时目录、不联网、不写用户账本）。
5. 蓝图 `product-blueprints/career.yaml` 的 ready 故事 `us-h-recruiter-decide-bid` 双侧登记（`links.changes` 挂本 change，版本 10→11；status 保持 ready，不手改 verified）。

## 判据口径

- `acc-h-bid-1`：真跑 `commitment-ledger register-commitment`（id=`cm-bid-20261228`、deliver/refuse、两条带 counterCase 的判据 report-landed@v1 / tests-pass@v1、deadline=2027-01-31T00:00:00.000Z、atRisk=200）→ 竞价书携带已交付试作结果（2 个交付物，命令/路径/exitCode 可复跑证据）与竞价证据 → 真跑 `bid-review card --json --out`：卡片 `schema=bid-review-card/v1`、id=`brc-*`、`commitmentId=cm-bid-20261228`、`criteriaVersion={report-landed:1, tests-pass:1}` + 标签 `report-landed@v1, tests-pass@v1`、`atRisk=200`、`deadline=2027-01-31T00:00:00.000Z`、`trial.status=delivered` 且 2 个交付物、证据同时含竞价与试作且每条带 command/path、`answers=["accept","reject","need_more_info"]` 且标签为 接受/拒绝/需补充、`canAccept=true`、`--out` 与 `--json` 一致；真跑 `bid-review decide --card ... --json` 以 accept 拍板 → 记录 `bd-*` 含三形/决定人/卡片 id/承诺 id/判据版本/在险额/期限/证据快照并落盘；同内容重复提交幂等（added=false，账不变）；need_more_info 与 reject 也可作答落账；`--decision 行吧` → exit 1 `INVALID_DECISION` 且留痕账不变；`bid-review read --json` 三形计数 {decisions:3, accept:1, reject:1, need_more_info:1}。
- `acc-h-bid-2`：真跑 `commitment-ledger register-commitment` + `register-verdict` 登记一条 expiresAt=2026-12-25 的历史 pass 裁决（早于审阅时刻 `--now 2026-12-28T06:00:00.000Z`，且未手工跑 stale-scan）→ 竞价书引用该历史裁决（`history:[{verdictId}]` + 证据条目 `verdictId`）→ 真跑 `bid-review card --json`：`history[0]` 标 `stale=true`、`standing="stale"`、`staleReasons` 含 `expired(2026-12-25T00:00:00.000Z)`、`requiresReevidence=true`、`usableForAcceptance=false`；证据条目同样标陈旧且 `usableForAcceptance=false`（不计入可复跑证据）；`staleCitations` 至少 2 条（history + evidence）；`canAccept=false`；阻断项含 `STALE_HISTORY_CITED` 与 `STALE_EVIDENCE_CITED`；审阅不改写原登记账；真跑 `bid-review decide --decision accept` → exit 1 `STALE_ACCEPTANCE_BLOCKED` 且不写拍板留痕账；`--decision need_more_info` → exit 0 落账且记录保留 `staleCitations`。

## 诚实边界（蓝图文案 ↔ 实现口径登记）

- 蓝图场景写「卡片展示承诺 id + 判据版本 + 可复跑证据 + 在险额与期限」：承诺 id/判据版本/在险额/期限取自仓内 `commitment-ledger/v1` 登记账（判据版本为承诺当前冻结的 判据→版本 映射）；可复跑证据=命令/路径/裁决 id（与 commitment-market bid 证据口径一致），不接远端承诺登记服务、不联网。
- 蓝图场景写「候选方提交竞价（含试作结果）」：本基线尚无独立试作交付 CLI；竞价书按约定结构携带试作结果（`status=delivered` + `deliverables[].evidence[]`，含 command/path），审阅卡核对试作已交付、与竞价承诺一致且证据可复跑；缺试作/未交付/承诺不一致都会记阻断项。
- 蓝图场景写「以三形（接受/拒绝/需补充）作答」：本实现固定三形 `accept`/`reject`/`need_more_info`（兼容中文标签 接受/拒绝/需补充）；无结构标记的自由文本（口头「行吧」「ok」等）一律 `INVALID_DECISION` 拒收、不落账；留痕账为本地文件 `bid-decisions/v1`（append-only、内容寻址、同内容幂等），不做外部发布。
- 蓝图场景写「过期裁决标陈旧且不可作为接受依据」：审阅时在内存账本上复用 `commitment-ledger` 的陈旧扫描口径（到期 `expired(...)`、判据升版 `criterion_bumped(...)`/新增/移除、既有 stale 标记）标陈旧，不写回原账本；履约记录 `fr-*` 同样识别 stale/到期/判据版本变化；陈旧引用汇总 `staleCitations` 并把 `accept` 拒为 `STALE_ACCEPTANCE_BLOCKED`（只能 reject 或 need_more_info），`reject`/`need_more_info` 仍可留痕。
- 审阅卡是纯函数可复跑的 JSON 数据卡（`--out` 可落盘、`decide --card` 可复拍）；本实现不绘制前端 UI 卡片组件、不接 IM 审批流。

## 非目标

- 不把蓝图故事状态改成 verified（由 Tide gate / story verdict 按证据判定）。
- 不实现招聘流程管理/ATS、面试排期、发 offer 信或薪酬谈判。
- 不修改 `lib/commitment-ledger.js` 的账本格式；拍板留痕账是独立本地文件（schema `bid-decisions/v1`）。
- 不实现模型评分/自动拍板；三形决定必须由具名招聘方显式给出。