# Tasks: tenant-queue-wakeup

## 1. 实现（us-wxr-tenant-queue-wakeup）

- [x] 1.1 `agent-runner/tenant-quota-ledger.mjs`：schema 短哈希 NOTIFY 通道、release/cancel/回收发 `pg_notify`、专用 LISTEN 连接唤醒本地等待者（有等待者才连接、断线 250ms→5s 重连、close 时 UNLISTEN/关连接）、无事件轮询 25ms→1s 指数退避、超时语义不变、`stats()` 暴露唤醒计数
- [x] 1.2 `agent-runner/index.js`：收尾先 `tenantQuotaLedger.close()` 再 `pool.end()`
- [x] 1.3 `agent-runner/test/tenant-queue-wakeup.test.mjs`（2 条真实 PG 用例）+ `scripts/test-wanxing-runtime-stories.mjs` 增 A1/A2 探针

## 2. 验证（2026-12-31 实测）

- [x] 2.1 `node --test agent-runner/test/tenant-queue-wakeup.test.mjs` → 2/2 pass（连续 3 次稳定；A1 notify wakeup latency 5–31ms，wakeups=1，notifications=1；无事件兜底 4–5 polls）
- [x] 2.2 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-tenant-queue-wakeup --scenario A1` → `pass`
- [x] 2.3 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-tenant-queue-wakeup --scenario A2` → `pass`
- [x] 2.4 无 PG（PGPORT=1）该测试 2 条均显式 skip 并打印原因，不伪造通过
- [x] 2.5 `node scripts/check-story-acceptance-decl.mjs tenant-queue-wakeup` → `2 scenario declaration(s) valid`
- [x] 2.6 `openspec validate tenant-queue-wakeup --strict` → valid

## 3. 备注

- 实现来自 Tide sprint-1798660286197 pkt-004（提交 `0b589e190d`）；
- 遗留：广播唤醒未按租户过滤；`maxPollIntervalMs` 未暴露环境变量。
