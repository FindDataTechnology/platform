# yizuo-story-proposal-inbox-evidence Specification

## Purpose

锁定 yizuo 蓝图 `S-story-proposal-inbox`（agent 提议的新故事先进提案箱（未批））唯一验收场景
A1 的证据口径：提案岗发现缺口故事后提议写入，内容只落提案箱（可审阅），未确认前蓝图文件不变；
主理人批准后才写入目标蓝图并推进 version / history。证据以本仓 `lib/story-proposals.js` 的真实
提案箱读写与 `scripts/test-yizuo-stories.mjs` 的 A1 场景探针（真实临时蓝图 + 真实提案箱文件）为准，
并完成 `acceptance.yaml` 声明与蓝图 `links.changes` 双侧登记。

## ADDED Requirements

### Requirement: S-story-proposal-inbox 的验收以真实提案箱读写与蓝图字节不变为证据源

yizuo 蓝图的 `S-story-proposal-inbox` SHALL 以 `lib/story-proposals.js` 的
`proposeStoryProposal` / `listStoryProposals` / `approveStoryProposal` 与真实文件系统上的
临时蓝图、提案箱账本（`product-blueprints/story-proposals.json`、`story-proposals/1`）为证据对象；
判据 MUST 是可执行断言：提案写入若直接改动目标蓝图、提案箱读不回待审完整故事内容、或未确认前
蓝图字节发生变化，MUST 具名报红。

#### Scenario: 提案只落提案箱（可审阅），未确认前蓝图文件不变

- **WHEN** 运行 `node scripts/test-yizuo-stories.mjs --story S-story-proposal-inbox --scenario A1`
- **THEN** 退出 0：在隔离临时根目录写入夹具蓝图与提案箱后，`proposeStoryProposal` 返回
  `status: pending` 的新提案且提案箱账本可读回；目标蓝图文件在提议前后的字节完全一致
  （未确认前蓝图文件不变）；`listStoryProposals({ status: "pending" })` 能列出该提案且
  故事内容字段（含 acceptance 的 given/when/then）完整可审阅；仅在调用
  `approveStoryProposal` 之后，故事才被写入目标蓝图。

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs yizuo-story-proposal-inbox-evidence`
- **THEN** 1 条 dotted 场景声明 valid；`product-blueprints/yizuo.yaml` 的
  `S-story-proposal-inbox` 的 `links.changes` 含
  `yizuo-story-proposal-inbox-evidence`，且 status 仍为 draft（不手改 verified）