---
lane: fix
stories:
  - us-capset-snapshot-trace
---

# Change: facet-capset-snapshot-trace-evidence

## Why

`us-capset-snapshot-trace`（装配快照随工作卡固化并在结算记录可追溯）的实现在 2026-12-25
fix 车道 v0 已落地（`4b0da68060`）：`packages/facet-kernel/src/work.js` 的 `validateRunCard`
用 `verifyCapabilitySetSnapshot` 校验 `card.capabilitySet`（形状 + digest），合法快照随卡固化；
`facet work declare` / `facet work show` 暴露同一快照；结算 `evidence` / `ledger` 行在卡带快照时
写入 `capabilitySet{digest,goal,role,selected[]}`、无快照时不写该字段。

但蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`（无活跃/已归档载体
change），Goal Loop 因而持续把它列为 story gap。原有回归测试还有一处环境隔离缺口：CLI 用例
只清理了部分 `FACET_*` 变量，继承了调用方的 `FACET_WORK_STORE_URL` 时会连到共享 PG work book，
复用同名旧任务而看不到本地声明结果；测试也没有通过 CLI 覆盖篡改用例与「两张卡同一 executor 同拍
结算」的完整验收形状。

本 change 只补故事证据载体、可复跑场景判据并修正测试环境隔离，不改已经生效的装配/结算行为，
不改故事正文与 ready 状态（不把故事标成 verified）。

## Stories

- `us-capset-snapshot-trace` — 装配快照随工作卡固化并在结算记录可追溯。

## What Changes

1. `scripts/test-facet-capset-snapshot-trace.mjs`：3 条参数化场景判据，全部走真实用户面/内核：
   - `ac-capset-card-valid`：`facet capability resolve` 产出 `capability-set/1` 快照写入 run card，
     `facet work declare` 声明后 `facet work show` 读回 digest/selected 一致且任务 pending；
   - `ac-capset-card-tampered`：篡改 selected 与错 schema 两种卡经 `facet work declare` 均被拒为
     `INVALID_CARD`（信息分别含 `digest does not match` / `schema`），`facet work list` 无任务；
   - `ac-capset-settle-ref`：带合法快照与无快照两张卡由同一确定性 executor 在同一 tick 结算，
     重开落盘 work book 后 `evidence` 与 `ledger` 对带快照卡均含
     `capabilitySet{digest,goal,role,selected[]}`、无快照卡均不含该字段。
2. `test/facet-work-capability-set.test.mjs`：CLI 子进程环境补齐 `FACET_WORK_STORE_*` /
   `FACET_PACKS_DIR` / `FACET_WORK_PROJECTS` 清理；新增 CLI 篡改拒绝用例，结算用例合并为
   同一 executor 同拍结算两张卡并断言字段键集。
3. `openspec/changes/facet-capset-snapshot-trace-evidence/acceptance.yaml`：3 条 dotted 场景声明
   （`us-capset-snapshot-trace.ac-capset-card-valid` / `ac-capset-card-tampered` /
   `ac-capset-settle-ref`）。
4. `specs/capability-assembly/spec.md`：锁住快照校验/固化与结算引用的验收口径。
5. 蓝图 `product-blueprints/facet-capability-assembly.yaml` 故事登记 `links.changes`，版本 8→9；
   status 保持 ready，verified 由 Tide 证据链判定。

## 判据口径

- 合法路径必须使用真实 `facet capability resolve` 输出（临时 packs 目录 + 真实 manifest），
  不手工捏造 digest；`declare` 与 `show` 必须是真实 CLI 子进程且隔离外部 work store 环境变量。
- 篡改负例覆盖「改 selected 内容」与「schema 错」两条，断言错误码 `INVALID_CARD`、错误信息
  关键字与 `work list` 为空（不落任务记录）。
- 结算路径用真实 work kernel + 落盘 jsonl work book，两张卡同拍 tick、同一 executor 执行；
  结算后重开 work book 读 `evidence` / `ledger`，带快照行 capabilitySet 键集恰为
  `digest,goal,role,selected`，无快照行 `Object.hasOwn(..., "capabilitySet") === false`。

## 非目标

- 不改 `packages/facet-kernel/src/work.js` / `capability-assembly.js` 的既有实现；
- 不改 `product-blueprints/facet-capability-assembly.yaml` 的故事正文与 ready 状态；
- 不改历史归档 change。

## Impact

- 文档：`product-blueprints/facet-capability-assembly.yaml`、
  `openspec/changes/facet-capset-snapshot-trace-evidence/*`。
- 测试：`scripts/test-facet-capset-snapshot-trace.mjs`、
  `test/facet-work-capability-set.test.mjs`。
