---
lane: fix
stories:
  - us-tb-member-notify-choice
---

# Change: team-member-notify-choice-evidence

## Why

`product-blueprints/team-builder.yaml` 的故事 `us-tb-member-notify-choice`（建队时为岗位选择消息通知机制）的实现已在基线落地（上一批 pkt-074）：

- `lib/team-notify.js`：岗位 `notification` 声明形状闸（`channel` ∈ websocket/sse/inbox/email/webhook，`tier` ∈ all/outputs/exceptions/silent，`routes` 逐事件声明 `{on, to: {kind: user|agent, id}}`），未知字段/渠道/档位/收件人 fail-closed 点名拒绝；`checkMemberNotificationChannelAvailable` 对照部署可用性如实报告不可用（不静默丢通知、不改走默认渠道）；`buildMemberNotifications` 产出统一通知形状（`recipient_kind=user|agent`）。
- `lib/notification-channels/index.js`：`channelAvailability()` / `enabledChannelIds()` 按发送函数同一前置条件判断部署启用状态；`sendInbox` 支持 `recipient_kind=agent` 与 `source=member-notify`。
- `server/fleet-template.js` + `server/fleet-provisioner.js` + `server/blueprint-validate.js`：模板解析、建队/升级/导入与蓝图（保存团队模板）校验对照部署可用性，声明未启用渠道返回 `fleet_member_notification_channel_unavailable` 并点名岗位与渠道。
- `server/member-notify.js` + `server/fleet-onfinished.js` + `server/routes/fleets.js` + `server/routes/fleets-db.js`：运行期 `deliverMemberNotification` 按声明渠道单渠投递（任务收尾钩子 done→output / failed→exception），岗位 `notification` 声明随 `fleet_members.notification` 落库，POST/PATCH 写面复用同一套闸。
- `test/team-member-notify-choice.test.mjs`（5 条）与 `test/team-member-notify-routes.test.mjs`（1 条）覆盖 A1/A2。

但蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml` 场景声明，Tide 的实时缺口扫描持续把该故事判成 story gap，场景证据链无法闭合。本 change 只做验收收口：补独立可复跑的 story 场景探针、建立 story-evidence change 并登记 `links.changes`，不重复实现业务逻辑、不改故事正文与 `status: ready`（不手改 verified），也不改历史归档。

## Stories

- `us-tb-member-notify-choice` — 建队时为岗位选择消息通知机制（r-owner / r-agent，yizuo-platform）。

## What Changes

1. 新增 `scripts/test-team-member-notify-stories.mjs`：两条场景的真实可执行判据（独立探针，带 lane-skip 标记）：
   - `A1`：以模板（甲=`channel: inbox` 收件人 `{kind: user, id: owner@example.com}`；乙=`channel: webhook` 收件人 `{kind: agent, id: reviewer-agent}`）经真实 `provisionFleetFromTemplate` 与真实 SQLite `fleets-db` 实化团队；配置真实通知运行态（真实 `createNotificationStore` inbox 库 + 真实 `fetchImpl` webhook 记录）后各触发一条岗位产出通知——甲的通知只落 inbox（1 条、`source=member-notify`、`recipient_kind=user`，webhook 0 次），乙只走 webhook（1 次、收件人 `recipient_kind=agent`/`recipient_id=reviewer-agent`，inbox 不追加）；两条通知键集一致且 `recipient_kind ∈ user|agent`，webhook 内嵌通知与投递回执通知同形。
   - `A2`：部署仅启用 inbox（有通知库，webhook/email/sse/ws 均未启用）时：模板解析、蓝图校验（`email`）、建队校验对声明未启用渠道均返回 `fleet_member_notification_channel_unavailable` 并点名岗位（`member 'yi'`）与渠道（`notification.channel 'webhook'` / `'email'`），错误口径含「不可用」「不静默丢通知，也不改走默认渠道」，被拒模板不建队；真实 HTTP `PATCH /api/fleets/:id/members/:mid` 与 `POST /api/fleets/:id/members` 同样 400、不改写既有 inbox 声明、不建新岗位行；运行期触发返回 `reason=channel_unavailable` 且不落默认 inbox。
2. 新增 `openspec/changes/team-member-notify-choice-evidence/acceptance.yaml`：以 `command-succeeds` 声明覆盖 `us-tb-member-notify-choice.A1` / `.A2`。
3. 新增 `openspec/changes/team-member-notify-choice-evidence/specs/team-member-notify-choice-evidence/spec.md` 规格增量。
4. `product-blueprints/team-builder.yaml`：为 `us-tb-member-notify-choice` 登记 `links.changes: [team-member-notify-choice-evidence]`，蓝图 `version: 7 → 8`、`updated: 2026-12-29` 并追加 history v8；故事 `status` 保持 `ready`。

## 判据口径

- `A1`：`node scripts/test-team-member-notify-stories.mjs --story us-tb-member-notify-choice --scenario A1` → `pass ...A1`（exit 0）：两岗声明显式落库；甲只落 inbox 且 webhook 0 次；乙只走 webhook 一次且 inbox 仍 1 条；两条通知键集一致且 `recipient_kind` 分别为 `user` / `agent`。
- `A2`：`node scripts/test-team-member-notify-stories.mjs --story us-tb-member-notify-choice --scenario A2` → `pass ...A2`（exit 0）：未启用渠道在模板解析、蓝图校验、建队校验与真实 HTTP 写面均如实报告不可用并点名岗位与渠道；被拒模板不建队、被拒写面不改写既有声明且不建新行；运行期触发不静默改走默认渠道。
- `node --test test/team-member-notify-choice.test.mjs test/team-member-notify-routes.test.mjs` → 6/6 通过。
- `node scripts/check-story-acceptance-decl.mjs team-member-notify-choice-evidence` → 2 scenario declaration(s) valid。
- `node scripts/check-product-blueprint.mjs --strict product-blueprints/team-builder.yaml` → strict 通过（version 8）。
- `openspec validate team-member-notify-choice-evidence --strict` → valid。

## Non-goals

- 不改 `lib/team-notify.js`、`server/member-notify.js`、`lib/notification-channels/index.js`、`server/fleet-template.js`、`server/fleet-provisioner.js`、`server/blueprint-validate.js`、`server/routes/fleets.js`、`server/routes/fleets-db.js` 的既有通知行为与 schema；
- 不改 `product-blueprints/team-builder.yaml` 的故事正文 / acceptance 文本 / `status: ready`；
- 不改历史归档 change，不把故事手改成 verified（由 Tide gate/证据链判定）；
- 不覆盖在线真实 SMTP / 企业 webhook 端到端（探针以真实 inbox store 与真实 `fetchImpl` webhook 请求验证投递路径）。

## Impact

- 文档：`product-blueprints/team-builder.yaml`（links.changes + version 8 + history v8）、`openspec/changes/team-member-notify-choice-evidence/*`。
- 测试探针：`scripts/test-team-member-notify-stories.mjs`（独立探针；无参被单元分片收集时按 lane-skip 约定退出 0）。
- 既有测试回归：`test/team-member-notify-choice.test.mjs`、`test/team-member-notify-routes.test.mjs`。