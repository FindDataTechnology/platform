# Tasks

## 1. 故事证据载体

- [x] 1.1 扩展 `scripts/test-multi-machine-dev-fleet-stories.mjs`：支持 `us-mm-lease-reclaim` 故事，按 `--story us-mm-lease-reclaim --scenario A1|A2` 真跑 `lib/node-lease-reclaim.test.js` 的对应顶层用例（`--test-name-pattern "^A1:"` minPass=2 核对两条用例名，`"^A2:"` minPass=1 核对用例名，TAP 汇总核对通过条数），输出 `pass us-mm-lease-reclaim.<scenario>`；保留 `us-mm-facet-dispatch` 既有行为与无参退出 0
- [x] 1.2 新增 `acceptance.yaml`：以 `command-succeeds` 把 `us-mm-lease-reclaim.A1` / `.A2` 绑定到上述探针命令
- [x] 1.3 新增 `specs/tide-node-lease-reclaim/spec.md` 规格增量，锁住掉线节点回收为 offered + `node_lease_expired` 与防重复交付（A1）、在线心跳/持续 `task_events` 保护长跑卡且禁止固定时间误杀（A2）与探针真跑口径
- [x] 1.4 在 `product-blueprints/multi-machine-dev-fleet.yaml` 为 `us-mm-lease-reclaim` 登记 `links.changes: [multi-machine-dev-fleet-lease-reclaim-evidence]`（`status: draft` 保持不改），version 3 → 4，updated 2026-12-29，追加 history v4
- [x] 1.5 补全 `docs/tide/sprints/sprint-20261229-000715/pkt-046-change-summary/instance.json`（doc-change-summary@1.0.0，status=review）

## 2. 验证

- [x] 2.1 `node scripts/test-multi-machine-dev-fleet-stories.mjs --story us-mm-lease-reclaim --scenario A1` → `pass us-mm-lease-reclaim.A1`（tests 2 / pass 2 / fail 0）
- [x] 2.2 `node scripts/test-multi-machine-dev-fleet-stories.mjs --story us-mm-lease-reclaim --scenario A2` → `pass us-mm-lease-reclaim.A2`（tests 1 / pass 1 / fail 0）
- [x] 2.3 `node --test lib/node-lease-reclaim.test.js` → `tests 4 / pass 4 / fail 0`
- [x] 2.4 `node scripts/test-multi-machine-dev-fleet-stories.mjs --story us-mm-facet-dispatch --scenario A1|A2` 回归无破坏
- [x] 2.5 `node scripts/check-story-acceptance-decl.mjs multi-machine-dev-fleet-lease-reclaim-evidence` → 2 scenario declaration(s) valid
- [x] 2.6 `node scripts/check-product-blueprint.mjs --strict product-blueprints/multi-machine-dev-fleet.yaml` 与 `openspec validate multi-machine-dev-fleet-lease-reclaim-evidence --strict` 通过
- [x] 2.7 实时缺口扫描确认 `us-mm-lease-reclaim` 不再命中 no-carrier story gap（已被本 change 作为活跃载体承接）

## Workflow follow-up

- 已用 `openspec archive multi-machine-dev-fleet-lease-reclaim-evidence --yes --json` 归档到 `openspec/changes/archive/2026-12-29-multi-machine-dev-fleet-lease-reclaim-evidence/`，并把 `specs/tide-node-lease-reclaim/spec.md` 合并进主规格 `openspec/specs/tide-node-lease-reclaim/spec.md`（3 条 Requirement 新增，并补写主规格 `## Purpose`）；Goal Loop 扫描不再产出本 change 活跃缺口且 `us-mm-lease-reclaim` 无 story gap；故事 `status` 保持 `draft`，由 Tide gate/verdict 按 `acceptance.yaml` 的场景证据结算（不手改 `status`）。
- 后续若调整租约存活信号或回收路由，同步更新 `lib/node-lease-reclaim.test.js` 与场景探针，保持 A1/A2 用例名与 TAP 通过条数判据。