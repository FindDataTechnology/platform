---
stories:
  - us-h-seeker-approve-trial
---

# career 故事证据：求职者拍板试作边界（三件套）

## Stories

- us-h-seeker-approve-trial

## Why

career 蓝图里 `us-h-seeker-approve-trial` 已是 ready，检查器口径下它没有挂任何载体 change，两条 Given/When/Then 场景也没有被任何 `acceptance.yaml` 声明——蓝图无法把它判成 verified，story gap 扫描持续把它当无载体故事。

本仓此前的 `lib/trial-produce.js`（`career-trial-produce-evidence`）只消费「已确认」的边界记录来执行试作与留证，提案里明确登记了「人侧拍板流程（us-h-seeker-approve-trial）尚未实现，不伪造人侧签字」。本 change 把求职者拍板试作三件套边界与追加范围必须重立三件套落成可跑内核 + CLI + 场景探针：

- `lib/trial-approval.js`（纯函数，零 IO）：
  - 求职者侧审核 `reviewTrialProposal`：复用 `confirmTrialBoundary` 校验三件套（交付物+停止点写明 / 付费与否显式 / 知情同意产物归属+用途），额外要求 `consent.confirmedBy` 同时含求职者与对方、且求职者本人显式拍板（`seekerApproval.approved=true` + 时间 + `by` 只能本人）；缺任一 → `status=refused` / `code=TRIAL_BOUNDARY_INCOMPLETE` / `missing[]` 点名缺项、`startAllowed=false`、不产出边界；求职者明确拒绝 → `declined` / `SEEKER_DECLINED`。齐备且拍板 → 产出 `tb-*` 边界（可直接交给 `trial-produce.mjs produce`）与 `ta-*` 内容寻址拍板记录（含 seeker/counterparty/approvedAt/revision/supersedes/checks）。
  - 追加范围审核 `reviewScopeExpansion`：对方追加范围（`additions` / `request`）未重立三件套 → `status=rejected` / `code=SCOPE_EXPANSION_REQUIRES_NEW_BOUNDARY` / `rejectedAdditions[]` 逐项给原因（新增项需新边界、越过停止点、未知交付物等）、`continueAllowed=false`，旧边界不变；带 `reestablished` 全量新三件套时同样要求三件套齐备 + `confirmedBy` 含双方 + 求职者再次拍板，且新边界 id 必须变化、不得丢弃已确认交付物，才输出 `approved/reapproved` 新边界与 `approval.revision+1`、`supersedes` 旧边界。
  - 开工门禁 `gateTrialStart`：只有三件套齐备且附一致的求职者拍板记录（`approval.boundaryId` 对齐、双方均在 `confirmedBy`）才 `startAllowed=true`；裸边界未拍板 → `SEEKER_APPROVAL_REQUIRED`；记录不一致 → `APPROVAL_BOUNDARY_MISMATCH`。
- `scripts/trial-approval.mjs`（CLI）：`review` / `expand` / `start`；读写 JSON、`--out` 原子写、`--json`；退出码 0 = 已批准/允许继续，1 = 拒绝/不开工（结构化结果在 stdout），2 = 用法或 IO 错误。
- `lib/trial-approval.test.mjs`：11 条单测（含 CLI 端到端与批准边界交给 trial-produce 内核执行）。
- `scripts/test-career-stories.mjs`：新增 `us-h-seeker-approve-trial.acc-h-trial-1` / `acc-h-trial-2` 两条真跑 CLI 的场景判据。

缺的是 change 侧的场景声明与蓝图侧 `links.changes` 双侧登记。

## What Changes

1. `acceptance.yaml`：2 条 dotted 场景声明（`us-h-seeker-approve-trial.acc-h-trial-1` / `acc-h-trial-2`），target 指向 `node scripts/test-career-stories.mjs --story us-h-seeker-approve-trial --scenario <id>`。
2. `specs/career-seeker-approve-trial-evidence/spec.md`：本 change 的能力增量（两条场景可判 + 声明与蓝图双侧登记）。
3. `lib/trial-approval.js`、`scripts/trial-approval.mjs`、`lib/trial-approval.test.mjs`：求职者拍板三件套边界、追加范围重立三件套与开工门禁内核、CLI 与单测。
4. `scripts/test-career-stories.mjs`：两条场景判据（真跑 CLI，临时目录、不联网、不写用户账本）。
5. 蓝图 `product-blueprints/career.yaml` 的 ready 故事 `us-h-seeker-approve-trial` 双侧登记（`links.changes` 挂本 change，版本 19→20；status 保持 ready，不手改 verified）。

## 判据口径

- `acc-h-trial-1`：完整提案（交付物 d1/d2 + 停止点 + `paid:{paid:false}` 显式 + 知情同意 ownership/usage/confirmedBy=[求职者,对方]/confirmedAt + `seekerApproval{approved:true,at}`）→ `review` exit 0：`status=approved`、`startAllowed=true`、边界 `tb-*`、拍板记录 `ta-*` 钉住边界 id 与双方身份、checks 三项为 true；`start --record` 放行。逐项缺失（deliverables / stopPoint / paid / consent.ownership / consent.usage / 仅对方一方 confirmedBy / 无 seekerApproval）→ `review` exit 1：`status=refused` / `code=TRIAL_BOUNDARY_INCOMPLETE`、`missing` 点名对应缺项、`startAllowed=false`、`boundary=null`、报告含「不开工」；缺项记录过 `start` 门禁仍 exit 1 拒绝。
- `acc-h-trial-2`：对已拍板边界追加范围、未带重立三件套 → `expand` exit 1：`status=rejected` / `code=SCOPE_EXPANSION_REQUIRES_NEW_BOUNDARY` / `allowed=false` / `continueAllowed=false` / `boundary=null`，`rejectedAdditions` 逐项给原因（`addition_requires_new_boundary`、`beyond_confirmed_stop_point`、`not_in_confirmed_deliverables`），报告指明先重立三件套；重立三件套缺 paid / 仅对方确认 / 无求职者拍板 → 仍拒绝并点名缺项；重立完整三件套（交付物 d1/d2/d3、新停止点、有偿 paid、用途/双方确认/时间更新、求职者再次拍板）→ `expand` exit 0：`approved` / `reapproved=true` / `continueAllowed=true`、新边界 `tb-*` 不等于旧边界、`approval.revision=2`、`supersedes`/`previousBoundaryId` 指向旧边界、新边界通过 `start` 门禁；旧批准记录文件保持不变（旧边界仍 2 件交付物）。

## 诚实边界（蓝图文案 ↔ 实现口径登记）

- 蓝图场景写「由我确认」：本实现要求提案里显式带 `seekerApproval: { approved: true, at, by? }`（`by` 若给出必须等于 `seeker`），并核验 `consent.confirmedBy` 同时含 `seeker` 与 `counterparty`；不做真实登录/身份认证/电子签名，拍板记录是本地内容寻址 JSON（`ta-*`）。
- 蓝图场景写「对方发起或要求一次试作」：提案由本地 JSON 输入提供（`--input <file|->`），不接远端承诺登记服务或招聘平台，不联网。
- 蓝图场景写「先重立三件套再继续」：本实现要求给出全量 `reestablished`（不是增量补丁）并经 `reviewTrialProposal` 全量校验与求职者再次拍板；新边界必须 id 变化且不丢弃旧已确认交付物；追加项与交付物条目的自由文本对应关系不做语义匹配，按「新边界确实变化且覆盖旧交付物」判定。
- 边界本体复用 `lib/trial-produce.js` 的 `confirmTrialBoundary`（`tb-*` 内容寻址），拍板记录用 `ta-*` 内容寻址；纯函数 + 本地 JSON，不写用户目录默认账本（CLI 输出由 `--out` 显式落盘）。

## 非目标

- 不把蓝图故事状态改成 verified（由 Tide gate / story verdict 按证据判定）。
- 不修改 `lib/trial-produce.js` 的边界/履约记录 schema；不重做试作执行/提交/陈旧扫描。
- 不实现真实账号体系、电子签名或远端争议仲裁；不接外部招聘平台。