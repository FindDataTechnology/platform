# Tasks: verification-gate-receipt-identity

- [x] `scripts/tide-gate-record.mjs`：新增 `classifyOutcome`（`env_gated` 标记优先、`pass <story>.<scenario>` 断言其次、退出码兜底），场景态由它决定，`env_gated` 不再落成 pass
- [x] 同文件：回执新增 `machine`（`id/host/platform/arch/node`，`TIDE_MACHINE_LABEL` 覆盖主机名）；新增 `receiptKey`，回执库按 `(changeId, machine)` 并存（同机重跑 newest wins）
- [x] 同文件：回执判词三态化（fail > env_gated > pass），`source` 增 `gatedCount` / `markedCount`，证据在任何状态下都保留 `stdoutTail`
- [x] 同文件：新增 `--import <receipts.json>`（`importReceipts`），只接受带 `machine.id` 的回执，拒绝时退出 2 且不改库
- [x] 同文件：CLI 输出三态（`PASS` / `GATED` / `FAIL`），只有 `pass` 退出 0
- [x] `scripts/tide-blueprint.mjs`：新增 `gateVerdictFromReceipt`（`env_gated → env_gated_pending`），台账行带 `machine`
- [x] `scripts/probe-gate-receipt-identity.mjs`：三条场景（gated 单独成态 / 有断言才叫 pass / 跨机并存与回填）含反例，均输出 `pass us-vs-gate-receipt-identity.<scenario>`
- [x] `product-blueprints/verification-scaffold.yaml`：新增故事 `us-vs-gate-receipt-identity`，版本抬到 6
- [x] `docs/verification/cross-machine-evidence.md`：补「回执模型修复」一节（三态、机器身份、跨机回填、真引擎故事回落 ready 的处置）

## 收口

- [x] 本 change 三条探针场景全绿（`node scripts/probe-gate-receipt-identity.mjs`）
- [x] `node scripts/check-story-acceptance-decl.mjs verification-gate-receipt-identity` 通过
- [x] `node scripts/check-product-blueprint.mjs --strict product-blueprints/verification-scaffold.yaml` 通过
- [x] `node scripts/tide-gate-record.mjs --change verification-gate-receipt-identity` 记录回执（本机自证：探针不依赖引擎）
- [x] 既有 9 个 `verification-scaffold-*` change 用新模型重录回执；`us-vs-sample-real-engine` 回落 `env_gated`，其故事回落 `ready` + `device_tail_unverified`
