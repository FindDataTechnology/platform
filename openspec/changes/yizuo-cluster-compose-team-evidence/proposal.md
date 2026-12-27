---
stories:
  - us-yzc-compose-team
---

# yizuo-cluster 能力域组合成团队证据：us-yzc-compose-team

## Stories

- us-yzc-compose-team

## Why

`product-blueprints/yizuo-cluster.yaml` 的 `us-yzc-compose-team`（能力域组合成团队：
成员绑定角色与能力域、可启动进入值守；任一成员引用的能力域不可用时明确报该成员配置
缺失、不启动残缺团队）此前在本仓已有实现（`lib/capability-domain-team.js`、
`server/routes/capability-domain-teams*.js`、`server.js` 挂载、`node --test` 两条测试），
但蓝图侧没有挂任何活跃/已归档载体 change，也没有场景级可执行证据生产者
（acceptance.yaml + 探针脚本），故事停在 ready 且无法由 Tide 证据链判定。

本 change 只补证据载体与双侧登记，不改故事正文/状态，不手改 verified。

## What Changes

1. 新增 `scripts/test-yizuo-cluster-stories.mjs`：`us-yzc-compose-team` 两条场景的真实锚：
   - `A1`：真读 `site-plaza/capability-domains.json`，经 `composeCapabilityDomainTeam` /
     `presentCapabilityDomainTeam` / `startCapabilityDomainTeam` 验证按角色组队后每个
     成员绑定其能力域与角色、角色唯一、启动进入 `on_duty` 并记录 duty；再经真实
     HTTP 路由（express loopback + sqlite 落盘）跑 `GET /domains` → `POST` 组队（201）→
     `POST /:id/start`（200）→ `GET /:id` 读回 `on_duty`。
   - `A2`：成员引用不可用能力域（`ghost-domain`）时，组队带 `member_config_missing`
     warning；启动返回 `ok=false` / `code=member_config_missing`，`missingMembers` 与
     `error` 点名成员 id / 角色 / 能力域；团队保持 `stopped`、`duty=null`；HTTP 启动
     返回 409，且读回落盘状态仍为 `stopped`（不落任何部分启动状态）。
2. 新增 `openspec/changes/yizuo-cluster-compose-team-evidence/acceptance.yaml`：
   声明 `us-yzc-compose-team.A1` / `.A2` 两条 `command-succeeds` 证据探针。
3. `product-blueprints/yizuo-cluster.yaml`：为 `us-yzc-compose-team` 登记
   `links.changes: [yizuo-cluster-compose-team-evidence]`，version 1→2 并追加
   history 条目说明；故事 `status` 保持 `ready`（verified 由 Tide gate/证据链判定）。

## 非目标与证据边界

- 不改既有实现与故事验收正文（组件与验收口径沿用蓝图原文）。
- 不把 `us-yzc-iterate-without-rebuild` 的场景塞进本 change（另立载体）。
- 不手改 blueprint 故事状态为 verified；不改历史归档。