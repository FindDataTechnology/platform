# career-recruiter-write-commitment-evidence Specification

## Purpose

career 蓝图里 us-h-recruiter-write-commitment 已是 ready，检查器口径下它没有挂任何载体 change，两条 Given/When/Then 场景也没有被任何 acceptance.yaml 声明——蓝图无法把它判成 verified，story gap 扫描持续把它当无载体故事。

## ADDED Requirements

### Requirement: career 的 ready 故事 us-h-recruiter-write-commitment 以招聘方立契 CLI 的真实输出为证据源

career 蓝图的 `us-h-recruiter-write-commitment` SHALL 以本仓 `scripts/recruiter-commitment.mjs`（内核 `lib/recruiter-commitment.js`）的承诺草案审定、逐条编辑、立契登记、发出后改判据拒绝与重新立契输出为证据对象；判据 MUST 可执行（真跑 CLI，临时目录、不联网、不写用户账本），deliver/refuse 不能逐条编辑、判据缺 counterCase 仍立契、期限或在险额缺失仍立契、承诺发出后改判据未被拒绝或未提示「想换判据 = 重新立一份承诺」、老承诺原判据或原裁决被改写时 MUST 具名报红。

#### Scenario: 招聘方逐条审定承诺（正反两面可编辑、判据带 counterCase、期限与在险额必填）

- **WHEN** 运行 `node scripts/test-career-stories.mjs --story us-h-recruiter-write-commitment --scenario acc-h-commit-1`
- **THEN** 退出 0：真跑 `recruiter-commitment edit` 对 deliver/refuse 正反两面逐条 set/add/remove（每次只改指定一条，另一面与同面其他条不动）；`review` 完整草案返回 `approved` 且 checks 六项全 true、输出反映编辑后的正反面与每条判据 counterCase；缺 counterCase → `refused` / `COUNTERCASE_REQUIRED` 且 `missing` 与 `rejectedCriteria` 点名该条；缺期限或在险额 → `refused` 且 `missing` 点名 deadline/atRisk；审定不通过 `issue` 拒绝且不写账本；通过后 `issue` 登记进承诺登记账（`cm-*`、判据版本 1、期限归一、在险额与 counterCase 齐备），同内容重复立契幂等返回原 id 且不重写账本

#### Scenario: 承诺发出后改判据被拒且提示重新立契，老承诺带原判据与裁决留存

- **WHEN** 运行 `node scripts/test-career-stories.mjs --story us-h-recruiter-write-commitment --scenario acc-h-commit-2`
- **THEN** 退出 0：已立契且有裁决（`v-*`）的老承诺上真跑 `recruiter-commitment amend` 修改判据 → exit 1、`status=rejected` / `code=CRITERIA_FROZEN_AFTER_ISSUE`、`message` 含「想换判据 = 重新立一份承诺」、`requiresNewCommitment=true`、账本文件零改动；`original` 快照与 `commitment-ledger read` 读面均显示老承诺原判据（含原 counterCase 与版本 v1）与原裁决（含原判据版本快照）留存；`restate` 重新立契成功并产生新 `cm-*`，账本同时留存老承诺与老裁决、新承诺带新判据版本

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs career-recruiter-write-commitment-evidence`
- **THEN** 2 条 dotted 场景声明 valid；`product-blueprints/career.yaml` 的 `us-h-recruiter-write-commitment` 的 `links.changes` 含 `career-recruiter-write-commitment-evidence`，且 status 仍为 ready