# Tasks: yizuo-story-proposal-inbox-evidence

## 1. 故事证据载体

- [x] 1.1 核验既有实现与测试（上一批已落地）：`lib/story-proposals.js`（proposeStoryProposal / listStoryProposals / approveStoryProposal / rejectStoryProposal，提案箱账本 `product-blueprints/story-proposals.json`）、`scripts/tide-blueprint.mjs` 的 proposals/proposal/propose/approve/reject 子命令、`lib/story-proposals.test.js`（11 条）与 `scripts/test-yizuo-stories.mjs` 的 `S-story-proposal-inbox.A1` 探针
- [x] 1.2 新增 `acceptance.yaml`（1 条 `command-succeeds` 声明：`S-story-proposal-inbox.A1` → `node scripts/test-yizuo-stories.mjs --story S-story-proposal-inbox --scenario A1`）与 `specs/yizuo-story-proposal-inbox-evidence/spec.md`
- [x] 1.3 在 `product-blueprints/yizuo.yaml` 为 `S-story-proposal-inbox` 登记 `links.changes: [yizuo-story-proposal-inbox-evidence]`，version 6→7、updated 置 2026-12-29 并追加 history v7（故事正文、acceptance 与 status 保持 draft，不手改 verified）

## 2. 验证

- [x] 2.1 运行 `node scripts/test-yizuo-stories.mjs --story S-story-proposal-inbox --scenario A1`，`pass`（提案只落提案箱 pending、蓝图字节不变，批准后才写入蓝图）
- [x] 2.2 运行 `node --test lib/story-proposals.test.js`，11/11 通过
- [x] 2.3 通过 `node scripts/check-story-acceptance-decl.mjs yizuo-story-proposal-inbox-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/yizuo.yaml`、`openspec validate yizuo-story-proposal-inbox-evidence --strict`

## Workflow follow-up

- 归档时把 `specs/yizuo-story-proposal-inbox-evidence/spec.md` 合并到 `openspec/specs/yizuo-story-proposal-inbox-evidence/spec.md`；故事 status 保持 draft，由 Tide gate/证据链判定 verified。