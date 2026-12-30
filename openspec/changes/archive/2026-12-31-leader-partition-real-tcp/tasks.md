# Tasks: leader-partition-real-tcp

## 1. 实现（us-wxr-leader-partition-real-tcp）

- [x] 1.1 `test/fleet-leader-partition-real-tcp.test.mjs`：真实 PG 临时库 + 可冻结 TCP 代理（freeze 黑洞/解冻销毁 zombie upstream）+ 两副本 elections + runFleetController 门控的 A1 时序探针
- [x] 1.2 A2 无 PG 显式 skip 语义与不可达 PG 子进程 skip 自检
- [x] 1.3 `scripts/test-wanxing-runtime-stories.mjs` 增 `us-wxr-leader-partition-real-tcp.A1/.A2`

## 2. 验证（2026-12-31 实测）

- [x] 2.1 `node --test test/fleet-leader-partition-real-tcp.test.mjs` → tests 2 / pass 2 / fail 0 / skipped 0（本机真实 PostgreSQL 17.11 临时库）
- [x] 2.2 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-leader-partition-real-tcp --scenario A1` → `pass`
- [x] 2.3 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-leader-partition-real-tcp --scenario A2` → `pass`
- [x] 2.4 既有 `test/fleet-leader-election.test.mjs test/fleet-leader-partition.test.mjs test/fleet-leader-partition-real-tcp.test.mjs` → 14/14 pass（系统 Node 26.13.0）
- [x] 2.5 `node scripts/check-story-acceptance-decl.mjs leader-partition-real-tcp` → `2 scenario declaration(s) valid`
- [x] 2.6 `openspec validate leader-partition-real-tcp --strict` → valid

## 3. 备注

- 实现来自 Tide sprint-1798660286197 pkt-002（提交 `24c03f8414`）；
- 遗留：不测 PG 服务端 keepalive 清理精确时长；高负载机器时序余量有限。
