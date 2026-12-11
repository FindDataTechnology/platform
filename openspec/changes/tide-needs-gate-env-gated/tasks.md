# 任务：tide-needs-gate-env-gated

- [ ] 1.1 offerTask needs 门接受 ci-only-unknown 前置（与 F11 窄门同源，复用判定） — **verify**: lib/wave-ledger.test.js 绿 + 真链（rg 的 2.1 能 offer）
- [ ] 2.1 review
- [ ] 3.1 verify

## 注意

- 前置卡 status=done 的既有语义不变；只加第二可接受态且与 F11 条件同源。
- 这是 G14/F11 之后的第三层互堵（发现于 2026-12-12 04:45 全面板）。
- [ ] 4.1 collector 提交条件同源放行：runner 在 gate verdict=unknown 但 ci-only 窄门成立时，让 commitDelivery 视同 env_gated_pending（同源复用 F11 判定），交付得以提交进分支 — **verify**: rg 类交付由 collector 自动提交
