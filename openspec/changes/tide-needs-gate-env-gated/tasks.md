# 任务：tide-needs-gate-env-gated

- [x] 1.1 offerTask needs 门接受 ci-only-unknown 前置（与 F11 窄门同源，复用判定） — **verify**: `node --test lib/wave-ledger.test.js` 19/19 绿（`lib/wave-ledger.js:1402` 注入默认 `needsDoneOnly`、`:1441` 判定；正例：ci-only-unknown 前置注入 predicate 后 offer 成功；负例：ci=fail 与未判 running 前置仍 `needs_pending`；不传 predicate 时 done-only 不变）；`node --test server/tide-task-plan.test.js` 50/50 绿（F11 无回归）；`node scripts/test-unit-shard-coverage.mjs` 8/8（`lib/*.test.js` 在 CI 车道内）；真链：生产 `makeNeedsSatisfied` + `offerQueuedCards` 对真临时 sqlite 台账复跑 PASS——默认 sweep 拒（pending `rc-imp-ok`）→ 注入后 `rc-rev-ok` 转 `offered` → 同形状 ci=fail 仍 `pending` 且留 `queued`
- [ ] 2.1 review
- [ ] 3.1 verify

## 注意

- 前置卡 status=done 的既有语义不变；只加第二可接受态且与 F11 条件同源。
- 这是 G14/F11 之后的第三层互堵（发现于 2026-12-12 04:45 全面板）。
- 接线缺口（2026-12-12 实测，报调度岗；1.1 白名单只有 `lib/wave-ledger.js`）：`scripts/tide-run-backlog.mjs:1361` 的 `reclaimAndRegister(built, {...})` 未传 `needsSatisfied`（初始登记仍 done-only，只能靠每轮 `:1758` 的 `offerQueuedCards` 补推），`server/tide-dispatch.js:78` 的 `planOffers` 也未注入（conductor 车道仍 done-only）。4.1 卡应把这两处一并接上，否则第二态只在 backlog runner 的轮内推进路径生效。
- [x] 4.1 collector 提交条件同源放行：runner 在 gate verdict=unknown 但 ci-only 窄门成立时，让 commitDelivery 视同 env_gated_pending（同源复用 F11 判定），交付得以提交进分支 — **verify**: `node --test /tmp/f17-delivery-gate.test.mjs` 4/4 绿（改前红：`shouldCommitDelivery` 拒 unknown）；真 git 用例证明 ciPending=true 的 unknown 交付落成 commit 且 body 写 `ci-only pending`，ciPending=false 仍 0 commit。接线：`scripts/tide-run-backlog.mjs:3048` 用 `ciOnlyGatePendingOf` 现算 `ciDeliveryPending` 传入 `commitDelivery`（`:565`），`shouldCommitDelivery`（`:496`）只收该 predicate 结果，不自行重判。rg 类交付由 collector 自动提交
