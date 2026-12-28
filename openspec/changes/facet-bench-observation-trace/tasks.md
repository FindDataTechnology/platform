# Tasks

## 1. FACET 侧快照可追溯与 append-only 校验收尾（本 change）

- [x] 1.1 新增 `lib/bench-obs-snapshot-trace.js`：`validateQuality`、`validateTraceableSnapshot`、`explainSnapshot`、`verifyRevisionChain`、`compareRevisions`、`summarizeTraceability`（可追溯字段 fail-closed、`no_denominator` 空值 + 具名 gap code、revision 追加/覆盖/跳号/回退判定）
- [x] 1.2 新增 `scripts/bench-obs-trace-probe.mjs`：只读 CLI（`--days` / `--from` / `--to` / `--definition` / `--tenant` / `--json` / `--api` / 网关头参数），人读摘要与 `facet-obs-snapshot-trace/v1` JSON，退出码 0/1/2
- [x] 1.3 新增 `scripts/bench-obs-trace.test.mjs`：9 用例（字段缺失 fail-closed、`no_denominator` 空值与伪造 0/百分比拒绝、revision 链追加/覆盖/跳号/回退/身份漂移、窗口汇总、日范围、注入 stub probe、真实 HTTP stub CLI 退出码）
- [x] 1.4 对本机真实内核 API `127.0.0.1:8110` 运行 `node scripts/bench-obs-trace-probe.mjs --days 7` → 63/63 traceable（ok=60、no_denominator=3、revision 全部 2、具名 gap code `zero_done_cards` / `zero_attributed_cards`），exit 0
- [x] 1.5 `openspec validate facet-bench-observation-trace --strict` 通过

## 2. 上游内核阻塞（不在本仓，不声称完成）

- [ ] 2.1 验收 `acc-bench-obs-fact-1` 写侧：`zhiyantai-internal` 采集器写同一 `tenant_id+event_id` 事实两次幂等不重复计数；迟到数据重算同一逻辑快照新增 `revision n+1` 且 `revision n` 仍保留可查；源表与 `knowledge_units` 均无新增/改动
- [ ] 2.2 验收 `acc-bench-obs-fact-2` 写侧：有效分母为 0 时写入 `value=null`、`quality.status=no_denominator` 且带具名 `quality_gap_code`，不写 0 或伪造百分比
- [ ] 2.3 阻塞原因：`links.repos` 声明仓 `zhiyantai-internal` 不在当前工作树（基线 `284fedad` 为 paas 仓），Tide 指向路径 `/Users/chengsishi/finddata/zhiyantai-internal` 不存在；蓝图 `out_of_scope` 禁止在 FACET 另建第二套观测内核 <!-- // absolute-ok: 记录本机阻塞证据路径 -->

## Validation

- `node --test scripts/bench-obs-trace.test.mjs` → 9 pass
- `node scripts/bench-obs-trace-probe.mjs --days 7` → exit 0, 63/63 traceable
- `biome check lib/bench-obs-snapshot-trace.js scripts/bench-obs-trace-probe.mjs scripts/bench-obs-trace.test.mjs` → clean
- `openspec validate facet-bench-observation-trace --strict` → valid