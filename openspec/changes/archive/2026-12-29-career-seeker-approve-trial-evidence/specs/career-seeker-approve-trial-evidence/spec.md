# career-seeker-approve-trial-evidence Specification

## Purpose

career 蓝图里 us-h-seeker-approve-trial 已是 ready，检查器口径下它没有挂任何载体 change，两条 Given/When/Then 场景也没有被任何 acceptance.yaml 声明——蓝图无法把它判成 verified，story gap 扫描持续把它当无载体故事。

## ADDED Requirements

### Requirement: career 的 ready 故事 us-h-seeker-approve-trial 以试作边界拍板 CLI 的真实输出为证据源

career 蓝图的 `us-h-seeker-approve-trial` SHALL 以本仓 `scripts/trial-approval.mjs`（内核 `lib/trial-approval.js`）的试作三件套审核、求职者拍板、追加范围重立三件套与开工门禁输出为证据对象；判据 MUST 可执行（真跑 CLI，临时目录、不联网、不写用户账本），三件套缺任一仍开工、未经双方确认或未经求职者拍板仍开工、缺项不点名、追加范围未经重立三件套即放行、旧边界被悄悄扩大或重立丢弃已确认交付物时 MUST 具名报红。

#### Scenario: 试作开始前三件套齐备且经双方确认与求职者拍板才开工，缺任一不开工并回报缺项

- **WHEN** 运行 `node scripts/test-career-stories.mjs --story us-h-seeker-approve-trial --scenario acc-h-trial-1`
- **THEN** 退出 0：完整提案（交付物+停止点、付费与否显式、产物归属与用途经双方确认、求职者显式拍板）→ `review` 返回 `status=approved` / `startAllowed=true`，边界 `tb-*` 与拍板记录 `ta-*` 对齐且 checks 三项齐；`start --record` 放行；缺 `deliverables` / `stopPoint` / `paid` / `consent.ownership` / `consent.usage` / 双方任一未确认 / `seekerApproval` 任一 → `refused` / `TRIAL_BOUNDARY_INCOMPLETE`、`missing` 点名缺项、`boundary=null`、不开工，缺项记录过 `start` 门禁仍拒绝

#### Scenario: 对方追加范围未经重立三件套一律拒绝，重立完整并再次拍板后新边界取代旧边界

- **WHEN** 运行 `node scripts/test-career-stories.mjs --story us-h-seeker-approve-trial --scenario acc-h-trial-2`
- **THEN** 退出 0：未带 `reestablished` 的追加（新增范围/越过停止点/未知交付物）→ `expand` 返回 `rejected` / `SCOPE_EXPANSION_REQUIRES_NEW_BOUNDARY`、`continueAllowed=false`、`rejectedAdditions` 逐项给原因、不产出新边界且旧边界不变；重立的三件套不齐或未拍板 → 仍拒绝并点名缺项；重立完整三件套并经求职者再次拍板 → `approved` / `reapproved=true`，新边界 `tb-*` 取代旧边界（`approval.revision=2`、`supersedes` 指向旧边界、保留并包含新交付物），通过 `start` 门禁，旧批准记录保持不变

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs career-seeker-approve-trial-evidence`
- **THEN** 2 条 dotted 场景声明 valid；`product-blueprints/career.yaml` 的 `us-h-seeker-approve-trial` 的 `links.changes` 含 `career-seeker-approve-trial-evidence`，且 status 仍为 ready