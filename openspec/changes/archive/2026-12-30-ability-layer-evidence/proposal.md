---
lane: fix
stories:
  - us-ability-versioned-object
  - us-ability-registry-api
  - us-ability-rbac-operator
  - us-ability-upgrade-safety
  - us-ability-runtime-health
  - us-ability-channel-governance
  - us-ability-domain-import
---

# Change: ability-layer-evidence

## Why

`product-blueprints/ability-layer.yaml`（v1）新登记了 ability 层的长期契约与 8 条故事，其中 7 条已经在
FACET 主线上实现并落过线上验证：

- 版本化对象与纯解析内核：`packages/facet-kernel/src/ability.js`（manifest 校验、semver range 解析、
  lifecycle 门禁、FNV-1a rollout bucket、`diffAbilityManifests`）与 `lib/ability-store.js`（不可变发布、
  跨 major `compatibility.breaking` 声明门禁、通道指针晋级/回滚、mounts、relations、spawn executions）；
- 注册表 API / CLI / 可见面：`facet/ability-routes.js`（只读公开、写路径 RBAC）、`facet/cli/facet.js`
  `ability` 子命令、`web/src/lib/abilities-client.js` 与 `#/abilities` 页面（v6–v8 版本已上线：
  deploy/facet 镜像 `facet-801814c`，`/api/abilities` count=8）；
- 写路径 RBAC、契约事件与挂载漂移巡检：`lib/rbac-decision.js` 统一裁决点、`ability_contract_events`
  （v5 起带 `ability_entries` 版本归因）、`scripts/ability-mount-patrol.mjs`；
- 升级安全：v3 `getAbilityDiff` / `previewChannelMove`（`ability-diff/1`、`ability-channel-impact/1`）；
- 运行健康：v4 `getAbilityHealth`（`ability-health/1`）；
- 通道治理：v6 晋级门禁（`scripts/ability-channel-guard.mjs` + store 三态决策/高风险确认/回滚/防振荡）、
  v7 rollout（灰度百分比/cohort）、v8 spawn outcome 聚合；
- 领域导入：`scripts/ability-domain-import.mjs`（domains.json → ability/1 manifest、dry-run/apply 幂等、
  `--write-pack-refs` 回写），法律 serious-text 8 个 ability 已线上导入并可 resolve。

但这 7 条故事此前只有零散提交与真实验收，没有活跃 change、`acceptance.yaml` 与场景级证据声明，
蓝图 `links.changes` 也没有双边登记，故事无法从 `draft` 进入 Tide 证据核验。本 change 只补证据声明、
蓝图双侧登记与规格说明，不改运行时代码。

## Stories

- `us-ability-versioned-object` — 作为 r-ability-author，希望能力是独立不可变的 ability/1 对象并由纯解析内核产出挂载快照，使智能体只消费引用、历史快照可追溯。
- `us-ability-registry-api` — 作为 r-platform-operator，希望通过同一套 API / CLI / `#/abilities` 可见面读写版本化 ability，使人、运维和智能体读同一份可审计事实。
- `us-ability-rbac-operator` — 作为 r-platform-operator，希望写路径统一 RBAC（无身份 401、deny 优先、未知 action fail-closed、撤销即时生效）并支持契约事件归因与挂载漂移巡检，使写路径安全可审计。
- `us-ability-upgrade-safety` — 作为 r-ability-author，希望在升级前得到确定性版本 diff 与通道移动影响预览，使破坏性升级在移动通道前就被看见。
- `us-ability-runtime-health` — 作为 r-platform-operator，希望按版本聚合的健康报告与契约事件版本归因，使「哪个版本在用/成功率如何/为何被阻断」可回答。
- `us-ability-channel-governance` — 作为 r-platform-operator，希望晋级门禁、高风险确认、回滚防振荡、灰度分流与 outcome 观测都可量化执行，使能力升级可控可回滚。
- `us-ability-domain-import` — 作为 r-domain-owner，希望领域能力声明可以确定性生成 manifest、dry-run/apply 幂等发布并回写 pack refs，使领域能力清单直接变成线上真实版本。

## What Changes

1. 新增本 change 的 `acceptance.yaml`：15 条 `command-succeeds` 场景声明，覆盖上述 7 条故事在
   `product-blueprints/ability-layer.yaml` 中的全部 Given/When/Then 场景；每条目标都是仓内可复跑的
   `node --test` 命令（临时 sqlite / 本地路由 harness），不写线上、不需要网络。
2. 新增 `specs/ability-layer-evidence/spec.md` 与 `tasks.md`，锁定每条场景的证据口径与实测结果。
3. 新增 `product-blueprints/ability-layer.yaml`（v1）：上述 7 条故事的 `links.changes` 登记本 change；故事 `status` 保持 `draft`（verified 由 Tide gate/verdict 判定）。

## 判据口径（2026-12-29 实测，本 worktree）

- `acc-ability-versioned-object-1`：`node --test --test-name-pattern "publish requires compatibility.breaking|cross-major publish gate" lib/ability-store.test.js facet/ability-routes.test.mjs` → 2 tests / 2 pass / exit 0。
- `acc-ability-versioned-object-2`：`node --test packages/facet-kernel/src/ability.test.js` → 14 tests / 14 pass / exit 0（manifest 校验、range 解析、lifecycle 门禁、diff、rollout bucket）。
- `acc-ability-registry-api-1`：`node --test facet/ability-routes.test.mjs` → 11 tests / 11 pass / exit 0。
- `acc-ability-registry-api-2`：`node --test facet/cli/ability-commands.test.mjs web/src/lib/abilities-client.test.mjs` → 19 tests / 19 pass / exit 0。
- `acc-ability-rbac-operator-1`：`node --test test/ability-v2-rbac.test.mjs` → 3 tests / 3 pass / exit 0。
- `acc-ability-rbac-operator-2`：`node --test test/ability-mount-patrol.test.mjs` → 2 tests / 2 pass / exit 0。
- `acc-ability-upgrade-safety-1`：`node --test --test-name-pattern "v3 store: getAbilityDiff" lib/ability-store.test.js` → 1 pass / exit 0。
- `acc-ability-upgrade-safety-2`：`node --test --test-name-pattern "v3 store: previewChannelMove" lib/ability-store.test.js` → 1 pass / exit 0。
- `acc-ability-runtime-health-1`：`node --test --test-name-pattern "v4 store: getAbilityHealth" lib/ability-store.test.js` → 1 pass / exit 0。
- `acc-ability-runtime-health-2`：`node --test --test-name-pattern "v5 store" lib/ability-store.test.js` → 2 tests / 2 pass / exit 0。
- `acc-ability-channel-governance-1`：`node --test scripts/test-ability-channel-guard.mjs` → 2 tests / 2 pass / exit 0。
- `acc-ability-channel-governance-2`：`node --test --test-name-pattern "v6 store|v7 store|v8 store" lib/ability-store.test.js` → 3 tests / 3 pass / exit 0。
- `acc-ability-channel-governance-3`：`node --test --test-name-pattern "v6/v7/v8 routes" facet/ability-routes.test.mjs` → 1 pass / exit 0。
- `acc-ability-domain-import-1`：`node --test scripts/test-ability-domain-import.mjs` → 8 tests / 8 pass / exit 0。
- `acc-ability-domain-import-2`：`node --test --test-name-pattern "mergePackAbilityRefs|write-pack-refs dry-run" scripts/test-ability-domain-import.mjs` → 2 tests / 2 pass / exit 0。
- 线上可见面实证另见 `docs/ability-layer.md` §6（deploy/facet `facet-801814c`，`/api/abilities` count=8，legal-research@1.2.0 经 `confirmation_required` → 显式确认后 stable 1.1.0→1.2.0，resolve 8 个绑定 200，写接口无身份 401）。

## Non-goals

- 不改运行时代码、部署、线上数据；不重跑线上导入。
- 不把任何故事 `status` 手改为 `verified`；由 Tide gate/verdict 依据本 change 场景证据判定。
- 不为规划故事 `us-ability-multi-domain-rollout` 补证据（保持 draft 无 links）。
- 不在自动化验收里执行需要集群/线上 token 的命令（线上证据在 `docs/ability-layer.md` §6 留痕，不作为可离线复跑的 gate 命令）。

## Impact

- 新增：`openspec/changes/ability-layer-evidence/**`（`acceptance.yaml`、`specs/ability-layer-evidence/spec.md`、`tasks.md`）、`product-blueprints/ability-layer.yaml`（v1，含本 change 双侧登记）。
- 既有运行时代码与文档无改动。