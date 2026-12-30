---
stories: [us-vs-gate-receipt-identity]
domain: facet
---

# Proposal：gate 回执的机器身份与「环境受限」单独成态

## 背景

`scripts/tide-gate-record.mjs` 是 change 级判词的唯一入口：它真跑 `acceptance.yaml` 里的命令，把结果写成回执给看板判定。它原来只有一个判据——退出码 0 就是 pass。于是本机没有 ngspice / Lean 的机器上，探针如实打印 `env_gated … ok-with-explicit-gate`（退出码 0，因为验收命令带了 `--allow-env-gated`），回执就把它记成 `pass`，看板据此把 `us-vs-sample-real-engine` 判成 verified。同时回执里没有 `machine`，跨机跑出的真判词既无法回填也无法审计：同一 change 的回执被按 `changeId` 单条覆盖，谁跑的看不出来。

这是「不确定被折成确定」，直接违反蓝图 INV-3（不确定必须显式，never pass）。

## 范围

- `scripts/tide-gate-record.mjs`：
  - 场景判定从「退出码」改成「探针标记」：出现 `pass <story>.<scenario>` 才算有断言；出现 `env_gated` 一律不升级，单独成 `env_gated` 态；命令失败仍是 `fail`，且 `fail` 优先于 `env_gated`。
  - 回执带 `machine`（`id/host/platform/arch/node`，`TIDE_MACHINE_LABEL` 可覆盖主机名）。
  - 回执库按 `(changeId, machine)` 并存：同机重跑覆盖自己那条，另一台机器的判词并存。
  - 新增 `--import <receipts.json>`：把有能力机器产出的回执并入库；无 `machine` 的回执拒绝导入。
  - 证据保留 stdout 尾巴（任何状态都留），「本机没引擎」可审计。
- `scripts/tide-blueprint.mjs`：回执判词映射 `env_gated → env_gated_pending`（rank 3 < pass），并把 `machine` 带上看板行。
- `scripts/probe-gate-receipt-identity.mjs`：三条场景（gated 单独成态 / 有断言才叫 pass / 跨机并存与回填），含反例。
- `product-blueprints/verification-scaffold.yaml`：新增故事 `us-vs-gate-receipt-identity`，版本 6。

## 不在本 change 范围

- 不自动把 acceptance 的超时、退出码语义改成别的判据（仍是 `command-succeeds`）。
- 不引入回执签名/加密；机器身份是本轮的最小可审计单位。
- 不改 `lib/story-verdict.js`：它早就有 `env_gated_pending → device_tail_unverified → 保持 ready` 的判据，缺的是上游没人产出这个态。
