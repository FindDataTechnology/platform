---
lane: fix
stories:
  - S-story-proposal-inbox
---

# yizuo 提案箱证据：S-story-proposal-inbox

## Stories

- `S-story-proposal-inbox` — agent 提议的新故事先进提案箱（未批）：提案岗扫代码与领域发现的缺口以「故事提案」进箱，主理人逐条批/驳；未确认前蓝图文件不变。

## Why

`product-blueprints/yizuo.yaml` 的 `S-story-proposal-inbox`（提案岗发现一条缺口故事；
提议写入后内容只落提案箱（可审阅），未确认前蓝图文件不变）在本仓已有实现与场景测试
（上一批 pkt-057 落地，基线 `4bd46500a9f0b309579db11801b426c21bcf85ba`）：

- `lib/story-proposals.js`：`proposeStoryProposal` 把故事提案写入提案箱账本
  `product-blueprints/story-proposals.json`（`story-proposals/1`），只校验目标蓝图存在、
  不触碰蓝图文本；`listStoryProposals` / `getStoryProposal` 读回待审提案供审阅；
  `approveStoryProposal` 才把故事追加进目标蓝图并同步 version / updated / history；
  `rejectStoryProposal` 记录驳回且保持蓝图字节不变；
- `scripts/tide-blueprint.mjs`：`tide blueprint proposals | proposal <id> | propose <json> |
  approve <id> | reject <id>` 用户可见面（`--inbox <file>` 可隔离账本路径）；
- 可执行测试 `lib/story-proposals.test.js`（11 条）与场景探针
  `scripts/test-yizuo-stories.mjs` 的 `S-story-proposal-inbox.A1`（真实临时蓝图 + 真实提案箱文件，
  断言提案落箱 pending、蓝图字节不变、待审列表可读回完整故事内容，批准后才写入蓝图）。

但蓝图侧 `S-story-proposal-inbox` 没有挂任何活跃/已归档载体 change，也没有
`acceptance.yaml` 场景声明，实时缺口扫描因此持续把该故事列为 story gap
（`no_linked_change`、`evidence_missing: A1`、`scenarioCoverage.declared = 0`）。
本 change 只补故事证据载体、场景声明与蓝图双侧登记，不重复实现业务逻辑、不改故事正文与
`status: draft`（不手改 verified），也不改历史归档。

## What Changes

1. 新增 `openspec/changes/yizuo-story-proposal-inbox-evidence/acceptance.yaml`：
   以 `command-succeeds` 将 `S-story-proposal-inbox.A1` 绑定到既有场景探针
   `node scripts/test-yizuo-stories.mjs --story S-story-proposal-inbox --scenario A1`
   （期望 `pass`）。
2. 新增 `specs/yizuo-story-proposal-inbox-evidence/spec.md` 规格增量，锁住 A1 判据：
   提案写入只落提案箱账本（pending 可审阅、故事字段完整），未确认前蓝图文件字节不变；
   主理人批准后才写入蓝图并推进 version / history。
3. 新增 `proposal.md` / `tasks.md` / `tasks.yaml` / `.openspec.yaml`（本 change 载体）。
4. `product-blueprints/yizuo.yaml`：为 `S-story-proposal-inbox` 登记
   `links.changes: [yizuo-story-proposal-inbox-evidence]`，version 6→7、updated 置
   2026-12-29、追加 history v7 说明；故事正文、acceptance 与 `status: draft` 保持不变。

## 判据口径

- `node scripts/test-yizuo-stories.mjs --story S-story-proposal-inbox --scenario A1`
  → `pass S-story-proposal-inbox.A1`（exit 0）；
- `node --test lib/story-proposals.test.js` → 11/11 通过；
- `node scripts/check-story-acceptance-decl.mjs yizuo-story-proposal-inbox-evidence`
  → 1 scenario declaration(s) valid；
- `node scripts/check-product-blueprint.mjs --strict product-blueprints/yizuo.yaml`
  → strict 通过（version 7）；
- `openspec validate yizuo-story-proposal-inbox-evidence --strict` → valid。

## 非目标与证据边界

- 不改 `lib/story-proposals.js`、`lib/story-proposals.test.js`、`scripts/tide-blueprint.mjs`、
  `scripts/test-yizuo-stories.mjs` 既有实现与探针（上一批已落地并经本包复跑确认通过）。
- 不手改 blueprint 故事 `status` 为 verified；不改历史归档；验证口径仅覆盖 A1 场景。