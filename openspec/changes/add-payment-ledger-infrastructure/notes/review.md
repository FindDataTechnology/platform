# Review Verdict: PASS

## Change: add-payment-ledger-infrastructure
## Wave: backlog-1797102915791-1ousr4
## Baseline: b9e19b2a52e93b8712efc66aee28f5a28d976c86
## Branch: drive/add-payment-le
## Review Date: 2026-12-13

---

## Summary

**What this change does:** Working-tree delta vs baseline (21 files, +1409/−292) closes the money path of `fd-payments`: business modules' money routes now settle against the ledger port (`fd-payments/src/ledger-client.js`) instead of the model gateway's `adjustBalance`. `gateway/market.js` uses `payments().wallet/settleMarket/refundMarket`; `gateway/packs-internal-routes.js` host-settle posts `owner=key.deployer` to `/debit`; `fd-payments/src/split.js` gains `creditUsed` (supplier receivables drawn FIFO after realization) and the `refundMarket` reverse legs; usage backfill gets a service facade + honest drain probe.

---

## ① Spec Consistency — delta Scenarios vs diff

| Requirement / Scenario | Evidence |
|---|---|
| R1 收单不落在网关 / 网关只认额度 | Payment logic confined to `fd-payments` (channels/ adapters + ledger); gateway modules contain zero payment-protocol code (diff of `gateway/market.js` removes all balance-adjust calls) |
| R2 一本账可核平 / 无平行账 | `fd-payments/test/` 222/222 (incl. `reconcile.test.mjs` identity checks); `credential-boundary.test.mjs` static gate: zero `adjustBalance` in `server/ gateway/ agent-runner/ lib/` (only importer is `fd-payments/src/gateway-admin.js`) |
| R3 回调重放不重复入账 / 金额不符不入账 | `payment-callback.test.mjs` 21 cases incl. replay/concurrent-replay/amount-mismatch/tamper/missing-sig (part of 222/222) |
| R4 桥失败挂账不丢 / 退款反向 | `quota-bridge.test.mjs` outbox + retry tests; ledger-first-then-push order proven by spy tests |
| R5 市场分成守恒（同成交记同账本） | `split-conservation.test.mjs` 12/12 incl. 4 new credit/refund-conservation cases with negative controls; `scripts/test-market-revenue-share.mjs` 14/14 on real ledger service + loopback socket |
| R6 模块只见账本 / 渠道可替换 | `ledger-client.js` HTTP port (degraded → 503/502, never a second book); `channels/index.js` adapter registry |
| R7 渠道未配置不假支付 / 兑换码兜底 | availability gate + `redeem()`/`manualCredit()` tests (part of 222/222) |

Unchecked remainders are honestly marked BLOCKED(needs-environment) in tasks.md (§6.3 process-level isolation, 7.2 real end-to-end, 7.3 CI, 8.1 real Postgres, 8.2 real gateway, 8.4 independent deploy) — no scenario was ticked green without evidence.

## ② Code Quality (ponytail-review)

- No must-fix found. Idempotency keys partitioned per leg (`mkt:<id>:charge|credit|supplier` and `:refund:*` segments) so retry/replay cannot double-pay; `drawFromReceivables` replays by idempotency key before re-realizing receivables; whole settlement is one store transaction.
- Safety: wallet-first-then-gateway ordering preserved; degraded ledger client fails loudly (503/502 with reason), never silently books in-process.
- Tests non-tautological: new split-conservation cases assert balances, entry keys and reconciliation after each leg; worker mutation experiments (documented in tasks.md §19) kill the mutants.
- Nice-to-have (non-blocking): `gateway/market.js:260` builds a fresh `createLedgerClient()` on every call via `const payments = () => deps.payments ?? createLedgerClient()` — env re-parse per request; trivial at this load.

## ③ Workspace Constraints (四条硬约束)

1. 只改点名文件: all 21 modified + 3 new files are inside the wave whitelist (fd-payments/**, gateway/market.js, gateway/packs-internal-routes.js, scripts/test-*.mjs, openspec change dir, tmp/); no out-of-bounds file touched.
2. 未跑全量 CI: honest — full repo CI (7.3) BLOCKED(needs-environment), no node_modules locally; this review ran the change's declared suites instead.
3. 未合并 main: branch `drive/add-payment-le`, HEAD == baseline b9e19b2a5, zero merges.
4. 未 commit: all changes are working-tree only (git status: M/??), nothing staged/committed.

## Reproducible evidence (reviewer reruns, this machine)

- `node --test fd-payments/test/` → `tests 222 / pass 222 / fail 0`
- `node --test fd-payments/test/{split-conservation,ledger-client,gateway-port-market,credential-boundary,usage-facade}.test.mjs` → `tests 60 / pass 60 / fail 0`
- `node --test scripts/test-market-revenue-share.mjs scripts/test-platform-billing.mjs` → `tests 26 / pass 26 / fail 0`
- `node scripts/test-unit-shard-coverage.mjs` → `tests 8 / pass 8 / fail 0`
- `openspec validate add-payment-ledger-infrastructure --strict` → `Change 'add-payment-ledger-infrastructure' is valid`
- Static gate rerun: `grep -rn "adjustBalance\|SUB2API_ADMIN\|SUB2API_MINT_KEY" server/ gateway/ agent-runner/ lib/` → only `fd-payments`-internal references (`lib/sub2api-admin.js` client itself, `server/sub2api-usage.js:40` existence check only, key-name registry)

## Verdict

**PASS** — code delivered vs baseline satisfies every locally-testable Requirement/Scenario of the payment-ledger delta; tests run green by reviewer with negative controls intact; environment-gated items are honestly left unchecked. Remaining blockers are deployment-side (§8.4), not code-side.

verdict: pass