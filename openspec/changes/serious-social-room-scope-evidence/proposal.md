---
lane: fix
stories:
  - us-zhiyu-room-scope
---

# Change: serious-social-room-scope-evidence

## Why

`us-zhiyu-room-scope`（一场一域——空间的内容与权限不越界）的实现已经在 2026-12-28 落地于本仓（sprint-20261227-222603 pkt-064，commit `26bc9aa068`）：

- `gateway/zhiyu/store.js`：`roomListFor(email)` 只按 ACTIVE 席位收口（owner 保留自己的房间；退场/被移除的历史席位不再出现在列表）；`commMetrics(email)` 传入调用者身份时把聚合计数与延迟样本收窄到调用者自己的房间（含 active user 席位与 active facade 席位），不再泄露别场房间/成员/嵌入席位计数；
- `gateway/zhiyu/index.js`：`/api/zhiyu/metrics` 带 `user.email` 收口；`authorize(req, res, roomId)` 只有 owner 或 ACTIVE 的 user/facade 席位可见，非成员对房间读面/写面一律 404（与不存在的房间同一响应）；
- `gateway/fleet-room-bridge.js`：订阅路由按席位 `state === "active"` 放行，不再按 `presence` 标签放行已退场成员；
- `gateway/zhiyu/capture-ingest.js`：投递只认 ACTIVE 席位（退场/被移除后 403）；
- `gateway/zhiyu/meeting-agent-routes.js`：机器面 actor 必须在会议室（`actorInRoom`），非成员 403，不能凭 cell 凭据 + 任意 actor 头读别场会议；
- 测试与探针：`scripts/test-zhiyu-room-scope.mjs`（真实 `registerZhiyuRoutes` + loopback HTTP，两条测试：A/B 独立空间互不可见；退场/被移除成员即刻收口）与 `scripts/test-serious-social-stories.mjs` 的 `us-zhiyu-room-scope.acc-zhiyu-scope-1` 场景判据。

但蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描因此持续把它列为缺口，场景证据链无法闭合。本 change 只做验收收口：核对现有行为、把已可复跑的探针登记为 story-evidence 载体、双侧登记关系，不改已经生效的作用域行为，也不把故事状态手改为 verified。

## Stories

- `us-zhiyu-room-scope` — 一场一域——空间的内容与权限不越界（r-host）。

## What Changes

1. 新增 `acceptance.yaml`：以 `command-succeeds` 绑定蓝图 `acc-zhiyu-scope-1` 到可复跑探针 `scripts/test-serious-social-stories.mjs --story us-zhiyu-room-scope --scenario acc-zhiyu-scope-1`。
2. 新增 `specs/serious-social-room-scope-evidence/spec.md` 规格增量，锁住跨空间读面/写面互不可见、作用域只认 ACTIVE 席位与探针可执行证据口径。
3. `product-blueprints/serious-social.yaml`：为 `us-zhiyu-room-scope` 登记 `links.changes: [serious-social-room-scope-evidence]`，蓝图 version 9→10 并追加 history v10（故事正文、acceptance 文本与 `status: draft` 保持不变）。

## 判据口径

- `acc-zhiyu-scope-1`：`scripts/test-zhiyu-room-scope.mjs` 第一条测试真跑 `registerZhiyuRoutes` + `registerFleetRoomBridge` + `createCaptureIngestHandler` 的 loopback HTTP。空间 A（含 owner、agent 席位、嵌入 guest 席位与机密会话）与空间 B（owner + 成员 carol）互相独立；B 的成员 carol 查询：
  - `GET /api/zhiyu/rooms` 只列 B，响应全文不含 A 的房间 id/标题/agent 显示名/机密内容/guest 席位 id 与 ref/owner 邮箱；
  - 对 A 的读面（room 详情、messages、messages?after=0、events、stream、meetings/open、widget、attachments/status、fleet-subscriptions）全部返回 404 且响应不泄露 A 的任何内容；
  - 对 A 的写面（POST message、PATCH room、leave、takeover、remove、end）全部 404 且不泄露；
  - `/api/zhiyu/topics?q=机密` 返回空数组、`/api/zhiyu/notifications` 不泄露 A；
  - `/api/zhiyu/metrics` 只计 B（rooms=1、guestMembers=0、members=B 的成员数），不把 A 的嵌入席位算进来；
  - 反向对称：A 的 owner 只能列 A，访问 B 的详情 404。
- 同文件的第二条测试补充验证「作用域只认 ACTIVE 席位」：加入 A 后再离开或被移除的成员（仍是 B 的成员）立即失去 A 的列表/详情/消息/订阅（404），capture-ingest 投递 403，会议机器面 `to-say` 403 且读不到 A 的会议发言，A 结束时不向其发送纪要尾段；话题退订后话题板也不再列出。
- 另有既有相关单测 `node --test scripts/test-zhiyu-room-scope.mjs` 2/2 通过。

## Non-goals

- 不改 `gateway/zhiyu/*` / `gateway/fleet-room-bridge.js` 的运行时行为，不重实现房间作用域；
- 不改 `product-blueprints/serious-social.yaml` 的故事正文、acceptance 文本与 `status`（保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定）；
- 不改 `us-zhiyu-coattend-room` / `us-zhiyu-im-bridge-oneseat` / `us-zhiyu-guest-embed` / `us-zhiyu-presence-truth` / `us-zhiyu-message-dedup` 等其他故事的载体状态；
- 不改历史归档 change，不联网、不接触生产凭据。

## Impact

- 文档/规格：`openspec/changes/serious-social-room-scope-evidence/*`、`product-blueprints/serious-social.yaml`。
- 测试：复用既有可复跑探针 `scripts/test-serious-social-stories.mjs`（`us-zhiyu-room-scope.acc-zhiyu-scope-1`）与 `scripts/test-zhiyu-room-scope.mjs`，无新增运行时实现。