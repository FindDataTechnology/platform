# yizuo-invite-gated-entry-evidence Specification

## Purpose

锁定 yizuo 蓝图 `us-yz-invite-gated-entry`（内部试用按邀请进入，未授权者被明确挡住）两条验收场景的
证据口径：未获邀请的账号尝试进入 workspace 时被明确拒绝并指向邀请流程，且不渲染半截工作台（A1）；
已登录但无该 workspace 权限的账号直接访问 workspace 路径时返回 401/403 之一，且不泄露 workspace
内容（A2）。证据以 `server/routes/workspace-invites.js` 的真实 loopback HTTP 路由
（`GET /api/workspaces/:id`、`POST /api/workspaces`、`POST /api/workspaces/invite-requests`、
`GET /api/workspaces`）与 `lib/workspace-invite-gate.js` 的邀请门裁决（`decideWorkspaceEntry` /
`workspaceDenyBody` / `workspaceEntryView`）、`server/workspace-invite-store.js` 的落盘状态机
（`server/routes/workspace-invites.test.js`、`lib/workspace-invite-gate.test.js`）及
`scripts/test-yizuo-stories.mjs` 的 A1/A2 场景探针为准，并完成 `acceptance.yaml` 声明与蓝图
`links.changes` 双侧登记。

## ADDED Requirements

### Requirement: us-yz-invite-gated-entry 的验收以真实邀请门路由与裁决为证据源

yizuo 蓝图的 `us-yz-invite-gated-entry` SHALL 以真实 loopback HTTP 路由
（`server/routes/workspace-invites.test.js`）与邀请门裁决纯逻辑
（`lib/workspace-invite-gate.test.js`）为证据对象。未获邀请账号未被明确拒绝并指向邀请流程、
渲染半截工作台或泄露 workspace 字段，或已登录无权限账号未返回 401/403 或泄露 workspace 内容时，
MUST 具名报红（逐条断言见下列 Scenario）。

#### Scenario: 未获邀请账号被明确拒绝并指向邀请流程，不渲染半截工作台

- **WHEN** 运行 `node scripts/test-yizuo-stories.mjs --story us-yz-invite-gated-entry --scenario A1`
- **THEN** 退出 0：owner 经 `POST /api/workspaces` 建 workspace（201，`ui.workbench: true`）后，
  未获邀请的已登录账号（`provisioned: false`）`GET /api/workspaces/ws-trial` 返回 403、
  `ok: false`、`schema: "workspace-invite-gate/1"`、`code` 与 `error.code` 均为
  `WORKSPACE_INVITE_REQUIRED`、`error.message` 匹配 `/内部试用需邀请/`、
  `inviteFlow.requestPath === "/api/workspaces/invite-requests"` 且 `inviteFlow.method === "POST"`、
  `workspace === null`、`ui.render === "invite_gate"`、`ui.workbench === false`，响应文本不含
  workspace title 与 ownerEmail；`POST /api/workspaces/invite-requests` 返回 202 且申请为
  `pending`（管理员 admin group 可列出 1 条，普通账号 403）；`GET /api/workspaces` 对被拒账号返回
  空列表、owner 返回 1 条（`role: "owner"`）；纯逻辑 `workspaceEntryView` 在拒绝时
  `kind: "invite_gate"`、`showWorkbench: false`、`action.kind: "request_invite"` 且
  `action.path === "/api/workspaces/invite-requests"`，`workspaceDenyBody` 的 `workspace` 恒为
  `null`、`ui.workbench` 恒为 `false`、不含任何 workspace 字段。

#### Scenario: 已登录但无该 workspace 权限返回 401/403，不泄露 workspace 内容

- **WHEN** 运行 `node scripts/test-yizuo-stories.mjs --story us-yz-invite-gated-entry --scenario A2`
- **THEN** 退出 0：未登录（无身份）`GET /api/workspaces/ws-trial` 返回 401
  `WORKSPACE_AUTH_REQUIRED`、`workspace === null`、`ui.workbench === false` 且响应文本不含
  workspace title；已登录但无该 workspace 权限（在别的 workspace 有权限 → `provisioned: true`）
  返回 403 `WORKSPACE_FORBIDDEN`、`inviteFlow === null`、`workspace === null`、
  `ui.render === "forbidden"`、`ui.workbench === false`，响应文本不含 workspace title、ownerEmail
  与成员邮箱；直接访问子路径 `GET /api/workspaces/ws-trial/invites` 同样 403 且不泄露成员表；
  owner 本人进入 200（`role: "owner"`，成员与角色可见）、宿主管理员进入 200（`role: "admin"`）；
  纯逻辑 `workspaceEntryView` 对 401 给 `kind: "login"`、对无权限给 `kind: "forbidden"`，均
  `showWorkbench: false`；未启认证的本地部署（`authEnabled: false`）不设第二道名单，合成身份
  `owner@local` 可建 workspace（201，`ownerEmail: "owner@local"`）并进入（`via: "local"`），
  不存在的 workspace 返回 404。

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs yizuo-invite-gated-entry-evidence`
- **THEN** 2 条 dotted 场景声明 valid；`product-blueprints/yizuo.yaml` 的
  `us-yz-invite-gated-entry` 的 `links.changes` 含 `yizuo-invite-gated-entry-evidence`，且
  status 仍为 draft（不手改 verified）。