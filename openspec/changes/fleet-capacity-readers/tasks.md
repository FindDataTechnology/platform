# Tasks

## 1. 故事证据载体

- [x] 1.1 新增 `scripts/wanxing-capacity-truth-probe.mjs`：加载兄弟仓 fd-wanxing 真实 fleet-observer 应用 + SQLite 事件/统计账本 + 127.0.0.1 回环 HTTP 与 `scripts/capacity-report.mjs`，真跑 A1（带延迟分段回合事件 → 容量读面/board/小时汇总/缺段为 null 非 0/空数据集全 null+unknowns）与 A2（固定样本回放 → 容量报告 rollup 与 stats-db 两条读路，processes_needed=5 与实测并发 5 偏差 0% ≤20%，输出 unknowns 清单，二次回放一致）
- [x] 1.2 `scripts/test-wanxing-runtime-stories.mjs`：新增 `capacity-truth` 特性探测与 `us-wxr-capacity-truth.A1` / `A2` 两条判据（找不到实现/依赖或断言失败具名报红，不 skip、不静态锚）
- [x] 1.3 新增本 change `fleet-capacity-readers`：`acceptance.yaml`（2 条 dotted `command-succeeds` 场景声明）、`proposal.md`（`stories: [us-wxr-capacity-truth]` + `## Stories`）、`specs/fleet-capacity-readers/spec.md` 与本 `tasks.md`；蓝图 `us-wxr-capacity-truth.links.changes` 已指向 `fleet-capacity-readers`，同名 change 落地后双侧登记闭合，未改 `product-blueprints/wanxing-runtime.yaml` 与故事 status=ready

## 2. 验证（2026-12-30 实测）

- [x] 2.1 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-capacity-truth --scenario A1` → `pass us-wxr-capacity-truth.A1`（exit 0；临时检出钉住提交 fd-wanxing d88d9f9 真跑）
- [x] 2.2 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-capacity-truth --scenario A2` → `pass us-wxr-capacity-truth.A2`（exit 0）
- [x] 2.3 `node scripts/wanxing-capacity-truth-probe.mjs /Users/chengsishi/finddata/fd-wanxing A1` 与 `A2` → 均 `ok A1` / `ok A2`（exit 0；对本地 fd-wanxing 检出直接真跑）
- [x] 2.4 `node scripts/check-story-acceptance-decl.mjs fleet-capacity-readers` → `fleet-capacity-readers: 2 scenario declaration(s) valid`（exit 0）
- [x] 2.5 `node scripts/check-product-blueprint.mjs --strict product-blueprints/wanxing-runtime.yaml` → `OK — 11 story(ies), version 5` / `strict 通过`（exit 0）
- [x] 2.6 `openspec validate fleet-capacity-readers --strict` → `Change 'fleet-capacity-readers' is valid`（exit 0）
- [x] 2.7 `node scripts/check-product-blueprint.mjs changes --json` → 与 `us-wxr-capacity-truth` / `fleet-capacity-readers` 相关 errors/warnings 为 0（全仓 25 errors / 1289 warnings 均为其他既有 change 的方向问题，与本 change 无关）
- [x] 2.8 `node --test lib/story-evidence-decl.test.js lib/story-acceptance-audit.test.js` → tests 13 / pass 13 / fail 0（exit 0）
- [x] 2.9 `./node_modules/.bin/biome check scripts/wanxing-capacity-truth-probe.mjs scripts/test-wanxing-runtime-stories.mjs` → `Checked 2 files. No fixes applied.`（exit 0）；`git diff --check` → exit 0

## Workflow follow-up

- 归档时把 `specs/fleet-capacity-readers/spec.md` 合并进 `openspec/specs/fleet-capacity-readers/spec.md`；故事 `status` 由 Tide gate/verdict 依据本 change 场景证据判定，不手改。
- `capacity.queue_depth` 在 fd-wanxing 的 `fleet-capacity-readers` 实现中无 fleet 级来源（恒为 null 并列入 `unknowns`）；若运维需要 queue_depth 实测数值，应在 fd-wanxing 另立 change 接入队列深度来源并扩展 A1 判据。
- `usage_rows` 的五段延迟已落盘并在探针中逐段核对，但 `/api/fleet/v1/capacity` 目前只暴露 avg_turn_ms 与 by_harness p50/p95；是否在读面暴露分段聚合可后续另立 change。