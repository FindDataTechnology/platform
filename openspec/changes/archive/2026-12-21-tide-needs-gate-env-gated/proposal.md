---
stories: [us-tide-env-gated-has-exit]
---
## Stories

- us-tide-env-gated-has-exit — 环境门卡有确定的出口——真机轮来临时按登记清单兑现，而不是各自挂空

# Proposal: tide-needs-gate-env-gated

## Why（F17，2026-12-12 04:45 全面板实证）

`lib/wave-ledger.js:1420` 的 needs 门要求前置卡 `status === "done"`。但 lane 分支
的卡因 ci 恒 unknown 永远到不了 done（F11 只放行了 admit 侧的降级）。后果：**每条
多卡 change 的 needs 链全部堵死**——今晚 7 条 change 的 review/verify 卡全停在
queued，implement 卡停在 ready，多轮推进（G14）实际无法生效。

## What Changes

offerTask 的 needs 门把「前置已完成」的判定从 `status === "done"` 放宽为
「status === "done" ∨ 前置的 gate 已被 admit 级降级（ci-only unknown）」。第二态
必须与 F11 的窄门同源（复用 ciOnlyGatePendingOf 或等价判定），不得扩大。

## 判据

- 三卡 needs 链（implement→review→verify）在 ci 恒 unknown 的 lane 上能完整推进。
- 前置真 fail 时 needs 门仍然拒（负例）。
