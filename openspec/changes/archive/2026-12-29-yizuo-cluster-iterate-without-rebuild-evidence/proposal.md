---
lane: fix
stories:
  - us-yzc-iterate-without-rebuild
---

# Change: yizuo-cluster-iterate-without-rebuild-evidence

## Why

`product-blueprints/yizuo-cluster.yaml` 的 `us-yzc-iterate-without-rebuild`（增删成员/换域不推倒重来：
迭代时增删成员或替换能力域，其余成员不受影响；编排变更留有操作者与理由可追溯）已在上一批
pkt-014（基线 `bf031fcae1`）落地实现：`lib/capability-domain-team.js` 的
`applyCapabilityDomainTeamChange`（新增/移除/换域，未被改动的成员 `dutySince` 与团队
`duty.startedAt` 不变，新成员按角色在变更时刻进入值守，记录 `operator` / `reason` / `at` /
`before` / `after`）、`server/routes/capability-domain-teams.js` 的 HTTP 面
（`POST /:id/members`、`PATCH /:id/members/:memberId`、`DELETE /:id/members/:memberId`、
`GET /:id/changes`，sqlite 持久化变更记录）、`test/capability-domain-team-iterate.test.mjs` /
`test/capability-domain-team-iterate-routes.test.mjs`，以及 `scripts/test-yizuo-cluster-stories.mjs`
里 `us-yzc-iterate-without-rebuild` 的 A1 / A2 两条场景探针。

但蓝图上这条故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，Goal Loop
的实时缺口扫描仍把 `us-yzc-iterate-without-rebuild` 判为 `changes(0)` 的 story gap，场景证据链
无法闭合。

本 change 只补故事证据载体与双侧登记，不重复实现、不改故事正文/状态（不手改 verified），也不改
已经生效的增量编排行为。

## Stories

- `us-yzc-iterate-without-rebuild` — 增删成员/换域不推倒重来：运行中的团队新增成员（换一个能力域）
  时其余成员运行不中断，新成员按其角色进入值守；每次编排变更留有操作者与理由可追溯。

## What Changes

1. 新增 `openspec/changes/yizuo-cluster-iterate-without-rebuild-evidence/acceptance.yaml`：
   以 `command-succeeds` 将 `us-yzc-iterate-without-rebuild.A1` / `.A2` 绑定到既有探针：
   - `A1`：`node scripts/test-yizuo-cluster-stories.mjs --story us-yzc-iterate-without-rebuild --scenario A1`
   - `A2`：`node scripts/test-yizuo-cluster-stories.mjs --story us-yzc-iterate-without-rebuild --scenario A2`
2. 新增 `specs/yizuo-cluster-iterate-without-rebuild-evidence/spec.md` 规格增量，锁住两条场景的
   判据：真实能力域目录 + 纯函数 `applyCapabilityDomainTeamChange` + 真实 HTTP 路由（express
   loopback + sqlite 落盘）验证运行中团队增删成员/换域不影响其余成员，变更记录含
   `operator` / `reason` / `at` / `before` / `after` 且缺理由被拒不留记录。
3. `product-blueprints/yizuo-cluster.yaml`：为 `us-yzc-iterate-without-rebuild` 登记
   `links.changes: [yizuo-cluster-iterate-without-rebuild-evidence]`，version 2→3 并追加 history
   条目说明；故事 `status` 保持 `ready`（verified 由 Tide gate/证据链判定）。

## 非目标与证据边界

- 不改 `lib/capability-domain-team.js`、`server/routes/capability-domain-teams*.js` 等既有实现与测试
  （上一批 pkt-014 已落地并复跑通过），只在证据侧登记。
- 不改 `scripts/test-yizuo-cluster-stories.mjs` 既有探针逻辑（A1 / A2 已存在并经本包复跑确认通过）。
- 不手改 blueprint 故事状态为 verified；不改历史归档。