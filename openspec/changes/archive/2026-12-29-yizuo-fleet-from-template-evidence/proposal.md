---
lane: fix
stories:
  - us-yz-fleet-from-template
---

# yizuo 团队按模板实例化并值守证据：us-yz-fleet-from-template

## Stories

- `us-yz-fleet-from-template` — 智能体团队按模板实例化并值守：作为智能体团队负责人，希望从舰队
  模板一键实例化一支有角色、有编制、有节奏的智能体团队并让它持续值守，以便团队像可复用的
  组织件，开一支新队不是从零搭。

## Why

`product-blueprints/yizuo.yaml` 的 `us-yz-fleet-from-template`（A1/A2）在基线
`5c215bb79e676ae5a1330b573419894b5713ce76` 上是 `status: ready` 且没有挂任何载体 change，
也缺少以故事场景命名的可执行探针：

- 实现已在基线落地：`server/fleet-template.js` 是 pack `fleet` 段的单一解析器（members /
  ref 树 / cadence cron / orchestration 共用活舰队校验器）；`server/fleet-provisioner.js`
  的 `provisionFleetFromTemplate` 经 `POST /api/fleets/from-template` 把模板成员、ref 树
  （parentRef → parentId）、编排（ref → 成员 id）与 cadence 落成真实舰队行/岗位行，
  `POST /api/fleets/:id/start` 由负责人确认后按模板 cadence 物化/恢复真实值守任务并进入
  `on_duty`。
- 既有测试（`test/fleet-template-portability.test.mjs` 等）覆盖导出/导入与部分解析，
  但没有把「成环 / 坏 cron 的预校验 + 实例化被拒且零残留（不成立半支团队）」以及
  「实例化 → 负责人启动 → 按模板 cadence 进入值守」作为 `us-yz-fleet-from-template`
  的 A1/A2 场景探针锁定；成环错误文案也只报成员、未点名 `parentRef` 指向的那条边。
- 实时缺口扫描（`blueprintGapScan` 的 `storyGaps`）因此持续把该故事列为无载体故事，
  story verdict 给出 `no_linked_change`、`evidence_missing: A1, A2`。

本 change 只补故事证据载体、场景探针与最小文案修正（成环错误点名边），不重复大规模实现、
不改故事正文与 `status: ready`（不手改 verified），也不改历史归档或台账。

## What Changes

1. `test/fleet-from-template-story.test.mjs`（新增，真实 loopback express 路由 + 真实已装包
   + 真实 SQLite 团队库 + 真实 cron/任务 cell）：
   - `A1:` 经 `POST /api/fleets/from-template` 实例化带三名成员/ref 树/cadence/orchestration
     的 pack 模板：断言成员、`parentId`、`cadence`（cron/tz/promptTemplate）与编排
     `from/to` 已由 ref 重写为成员 id 落库；出生暂停（任务 parked）；`POST /api/fleets/:id/start`
     后按模板 cadence 物化并恢复两条真实值守任务（cron/tz/prompt/nextRun 对得上模板），
     `GET /api/fleets/:id` 两个 cadence 岗位为 `on_duty` 且 `evidence.nextRunAt === job.nextRun`，
     被动岗保持 `passive`。
   - `A2:` 对 parentRef 成环与 cron 不可解析两份模板：先经 `parseFleetTemplate` 预校验断言
     被拒并点名具体边（`member 'alpha' parentRef 'beta' chain forms a cycle`）/ 具体 cron
     （`member 'beta': invalid cron expression: 61 * * * *`）；再经真实 `POST /api/fleets/from-template`
     断言 400 拒收且错误里带同一边/cron，团队表与岗位表行数均为 0、值守任务数不变
     （不成立半支团队）。
2. `server/fleet-template.js`：成环错误文案补上 `parentRef` 指向（`member 'x' parentRef 'y'
   chain forms a cycle`），让「指出是哪条边」从成员名落到具体的父边；拒绝语义与
   `handoff_cycle` 码不变。
3. `scripts/test-yizuo-stories.mjs`：新增 `runFleetFromTemplateScenario` 与
   `us-yz-fleet-from-template.A1` / `.A2` 两条 CHECKS 判据（真跑新测试文件的同名用例）。
4. `openspec/changes/yizuo-fleet-from-template-evidence/`：`acceptance.yaml`（A1/A2 两条
   `command-succeeds` 声明）、`specs/yizuo-fleet-from-template-evidence/spec.md` 规格增量、
   `proposal.md` / `tasks.md` / `tasks.yaml` / `.openspec.yaml`。
5. `product-blueprints/yizuo.yaml`：为 `us-yz-fleet-from-template` 登记
   `links.changes: [yizuo-fleet-from-template-evidence]`，version 15→16、updated 置
   2026-12-29、追加 history v16；故事正文、acceptance 与 `status: ready` 保持不变。

## 判据口径

- `node scripts/test-yizuo-stories.mjs --story us-yz-fleet-from-template --scenario A1`
  → `pass`（exit 0）；
- `node scripts/test-yizuo-stories.mjs --story us-yz-fleet-from-template --scenario A2`
  → `pass`（exit 0）；
- `node --test test/fleet-from-template-story.test.mjs` → 2/2 通过；
- `node scripts/check-story-acceptance-decl.mjs yizuo-fleet-from-template-evidence`
  → 2 scenario declaration(s) valid；
- `node scripts/check-product-blueprint.mjs --strict product-blueprints/yizuo.yaml` → strict 通过；
- `openspec validate yizuo-fleet-from-template-evidence --strict` → valid。

## 非目标与证据边界

- 不改 `server/fleet-provisioner.js`、`server/fleet-reconcile.js`、`server/routes/fleets.js`
  的既有实例化/值守实现（只补 `server/fleet-template.js` 的成环错误文案）；
- 不手改 blueprint 故事 `status` 为 verified；不改历史归档或台账；
- 证据范围是本地真实路由 + 真实 SQLite 团队库 + 真实 cron/task cell 的实例化、启动、
  值守物化与拒收零残留；不覆盖真实模型回合执行（不触发值守任务的 LLM 调用）。
