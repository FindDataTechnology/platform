# Tasks

## 1. 故事证据载体

- [x] 1.1 新增 `openspec/changes/securities-replay-evidence/acceptance.yaml`，以 `command-succeeds` 绑定 `us-sec-deterministic-replay.acc-sec-replay-1` / `.acc-sec-replay-2` 到 `node scripts/test-securities-trading-stories.mjs --story us-sec-deterministic-replay --scenario <id>`
- [x] 1.2 新增 `specs/securities-replay-evidence/spec.md` 规格增量并同步 `openspec/specs/securities-replay-evidence/spec.md`（两次重放逐笔全等口径 + 清档后 `REPLAY_DATA_MISSING` 缺失区间且无 fills 口径 + 声明与蓝图双侧登记）
- [x] 1.3 `product-blueprints/securities-trading.yaml` 为 `us-sec-deterministic-replay` 登记 `links.changes: [securities-replay-evidence]`（`status: draft` 保持不改），version 6 → 7，updated 2026-12-29，追加 history v7
- [x] 1.4 补全 `docs/tide/sprints/sprint-20261229-000715/pkt-024-change-summary/instance.json`（doc-change-summary@1.0.0，status=review）

## 2. 验证

- [x] 2.1 `node scripts/test-securities-trading-stories.mjs --story us-sec-deterministic-replay --scenario acc-sec-replay-1` → `pass`（两次重放 3 笔成交逐笔全等：BUY 100@12 2026-01-04 → SELL 100@8 2026-01-07 → BUY 100@12 2026-01-09；input_digest/result_digest 相同；乱序写入与 REST 两次调用一致）
- [x] 2.2 `node scripts/test-securities-trading-stories.mjs --story us-sec-deterministic-replay --scenario acc-sec-replay-2` → `pass`（清理 3 根后重放被拒：REPLAY_DATA_MISSING，缺失区间 600519(1d) 2026-01-01T00:00:00.000Z ~ 2026-01-03T00:00:00.000Z 缺 3 根；REST 409 同形且无 fills）
- [x] 2.3 `node --test lib/securities-replay.test.mjs server/routes/securities-replay.test.js` → `tests 13 / pass 13 / fail 0 / skipped 0`
- [x] 2.4 `node scripts/check-story-acceptance-decl.mjs securities-replay-evidence` → 2 scenario declaration(s) valid
- [x] 2.5 `node scripts/check-product-blueprint.mjs --strict product-blueprints/securities-trading.yaml`、`openspec validate securities-replay-evidence --strict` 与 `git diff --check` 通过
- [x] 2.6 实时缺口扫描确认 `us-sec-deterministic-replay` 的 no-carrier hit 归零（links.changes 指向本 change）

## Workflow follow-up

- 已用 `openspec archive securities-replay-evidence --yes --json` 归档到 `openspec/changes/archive/2026-12-29-securities-replay-evidence/`，并把 `specs/securities-replay-evidence/spec.md` 合并口径落到 `openspec/specs/securities-replay-evidence/spec.md`（2026-12-29 pkt-024 已提前同步、内容一致，archive 判定 already in sync：specsUpdated=false，totals added 0 / modified 0 / removed 0 / renamed 0）；Goal Loop 扫描不再产出 `us-sec-deterministic-replay` 故事缺口或该 change 候选；故事 status 保持 draft，由 Tide gate/verdict 按本 change 的 acceptance.yaml 与实测证据判定是否 verified。
- 后续改动 `lib/securities-replay.js`（`MarketDataArchive` / `replayStrategy` / `ReplayDataMissingError`）或 `server/routes/securities-replay.js` 后，重跑两条场景判据与 13 条单测确认口径未漂移。