# career-recruiter-decide-bid-evidence Specification

## Purpose

锁定 career 蓝图 `us-h-recruiter-decide-bid` 的故事证据口径：以 `scripts/bid-review.mjs`（内核 `lib/bid-review.js`）的审阅卡 `card`、结构化拍板 `decide` 与留痕读面 `read` 的真实输出判定两条场景（审阅卡展示承诺 id/判据版本/可复跑证据/在险额/期限并三形作答 / 过期历史裁决标陈旧且不可作为接受依据），并登记 `acceptance.yaml` 声明与蓝图 `links.changes` 双侧关联。

## ADDED Requirements

### Requirement: career 的 ready 故事 us-h-recruiter-decide-bid 以审阅卡与结构化拍板 CLI 的真实输出为证据源

career 蓝图的 `us-h-recruiter-decide-bid` SHALL 以本仓 `scripts/bid-review.mjs`（内核 `lib/bid-review.js`）的审阅卡 `card`、结构化拍板 `decide` 与留痕读面 `read` 输出为证据对象；判据 MUST 可执行（真跑 CLI，临时目录、不联网、不写用户账本），卡片缺承诺 id/判据版本/可复跑证据/在险额/期限、三形之外的文本（口头「行吧」）落账、同内容重复拍板不幂等、引用过期裁决未标陈旧或仍可接受、陈旧引用下 accept 仍落账时 MUST 具名报红。

#### Scenario: 候选方提交竞价与试作后招聘方审阅卡展示裁决要素并以三形作答

- **WHEN** 运行 `node scripts/test-career-stories.mjs --story us-h-recruiter-decide-bid --scenario acc-h-bid-1`
- **THEN** 退出 0：真跑 `commitment-ledger register-commitment` 后，竞价书携带已交付试作结果（2 个交付物、命令/路径可复跑证据），`bid-review card --json --out` 输出 `bid-review-card/v1` 卡片（`brc-*`），展示 承诺 id=`cm-bid-20261228`、判据版本 `{report-landed:1, tests-pass:1}`（标签 `report-landed@v1, tests-pass@v1`）、可复跑证据（命令/路径，来自竞价与试作且每条可复跑）、在险额 200 与期限 2027-01-31T00:00:00.000Z、试作 2 个交付物，并以三形 `accept`/`reject`/`need_more_info`（接受/拒绝/需补充）作答；`bid-review decide` 三形均可落账（记录 `bd-*` 含卡片 id/承诺 id/判据版本/在险额/期限/证据快照/决定人/时间），同内容重复拍板幂等（added=false，账不变），`--decision 行吧` 拒收（exit 1 `INVALID_DECISION`）；`bid-review read --json` 三形计数正确

#### Scenario: 候选方引用过期历史履约记录时审阅卡标陈旧且不可作为接受依据

- **WHEN** 运行 `node scripts/test-career-stories.mjs --story us-h-recruiter-decide-bid --scenario acc-h-bid-2`
- **THEN** 退出 0：真跑 `commitment-ledger register-verdict` 登记已过期历史裁决（expiresAt=2026-12-25，未手工 stale-scan）并被竞价书 `history` 与证据引用；`bid-review card --json`（`--now 2026-12-28T06:00:00.000Z`）把该引用标 `stale=true`、`standing="stale"`、`staleReasons` 含 `expired(2026-12-25T00:00:00.000Z)`、`requiresReevidence=true`、`usableForAcceptance=false`，证据条目同样标陈旧且不计入可复跑证据，`staleCitations` 含 history+evidence，`canAccept=false`，阻断项含 `STALE_HISTORY_CITED`/`STALE_EVIDENCE_CITED`，且审阅不改写原登记账；`bid-review decide --decision accept` 被拒（exit 1 `STALE_ACCEPTANCE_BLOCKED`）且不写拍板留痕账；`--decision need_more_info` 可落账并保留 `staleCitations`

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs career-recruiter-decide-bid-evidence`
- **THEN** 2 条 dotted 场景声明 valid；`product-blueprints/career.yaml` 的 `us-h-recruiter-decide-bid` 的 `links.changes` 含 `career-recruiter-decide-bid-evidence`，且 status 仍为 ready