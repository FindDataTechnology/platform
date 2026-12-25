---
stories: [us-tide-verify-evidence-not-verdict]
---

# Proposal: tide-env-gated-ids-coherent — env-gated 的 id 口径三处不一致

## Stories

- us-tide-verify-evidence-not-verdict

## Why（2026-12-16 实测，task-conversation-surface 现场）

`cls: env-gated` 卡在本 workspace 上**永远拿不到 `pass`**，被判 `env_gated_pending`
且无法落账，整条 change 的 admit 反复缺 verify 段。逐层读代码后确认是三处口径分裂：

1. **`classForSpec`**（`scripts/tide-run-backlog.mjs:4070`）写
   `{ codeable: [], envGated: [spec.id] }` —— 写入的是**卡 id**（如 `"4.1"`）。
2. **`envGatedRows`**（同文件 `:3958`）用 `t.cls === "env-gated"` 收集，
   prompt 里也以卡 id 呈现。
3. **gate 的 `splitAcceptanceByClass`**（`server/tide-gate.js:141`）拿
   **acceptance item id**（如 `probe-script-shape`）去和 `envGatedTaskIds` 比对。
   `"4.1"` 永远不等于任何 acceptance id → `pending` 恒非空 → verdict 恒降级
   `env_gated_pending`；即使所有 acceptance 的真证明都是 pass。

**二次伤害**：`refreshEvidenceGate`（`lib/wave-ledger.js:1830`）只接受
`pass|block|unknown`，`env_gated_pending` 被 `verdict_not_settled` 拒写 →
admit 读 `evidenceRef.gateVerdict` 永远是旧值（实测 unknown）。

现场代价：4.1 卡反复重跑五次、land-sweep 两次、两次切快照，最后靠改 plan 的
`cls: codeable` 绕过——**绕过等于让 env-gated 这个物种不可用**。

## What Changes

1. `classForSpec` 写 acceptance ids 到 `envGated`（与 `codeable` 对称），
   不再写卡 id。
2. `envGatedRows` 的推导改从同一处 acceptance 级声明取（单一口径）。
3. `refreshEvidenceGate` 接受 `env_gated_pending`（它是判过的第四态，
   由 `TIDE_GATE_VERDICTS` 已承认）；admit 的 `gateVerdictOf` 已能读它。
4. 判据：一张 `cls: env-gated` 的卡，在 acceptance 全 pass 但 ci 尾巴 pending 时，
   gate verdict = `env_gated_pending` 且 `evidenceRef.gateVerdict` 同步可见；
   一张 acceptance 真 fail 的卡仍 `block`（负例）。

## Non-goals

- 不改 admit 的 env_gated_pending 接受语义（它已经正确）；
- 不改 verify 卡 ci 结构性问题的出口（`tide-regate --merged` 已正确）；
- 不做数据迁移（存量卡重跑即修正）。

## Impact

- 改：`scripts/tide-run-backlog.mjs`、`server/tide-gate.js`（若需注入）、
  `lib/wave-ledger.js`、各自 `.test.mjs`。
- 存量：已归档的 `task-conversation-surface` 用 plan 侧规避（cls: codeable），
  本 change 落地后该类卡可回归 env-gated。
