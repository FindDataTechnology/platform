---
lane: fix
stories:
  - us-yz-invite-gated-entry
---

# yizuo 内部试用邀请门证据：us-yz-invite-gated-entry

## Stories

- `us-yz-invite-gated-entry` — 内部试用按邀请进入，未授权者被明确挡住：作为智能体团队负责人，希望只有被邀请的账号能进 workspace，未授权访问得到明确拒绝，以便内部试用期边界清晰、不靠口头约定。

## Why

`product-blueprints/yizuo.yaml` 的 `us-yz-invite-gated-entry` 实现已在上一批
（`sprint-20261228-050725` pkt-071，提交 `66afcbdea8`）落地：

- `lib/workspace-invite-gate.js`：唯一入口裁决 `decideWorkspaceEntry` 与 `INVITE_FLOW` /
  `INVITE_CODES`（`WORKSPACE_AUTH_REQUIRED` / `WORKSPACE_INVITE_REQUIRED` /
  `WORKSPACE_INVITE_EXPIRED` / `WORKSPACE_INVITE_REVOKED` / `WORKSPACE_FORBIDDEN`）；
  `workspaceDenyBody` 拒绝体 `workspace` 恒为 `null`、`ui.workbench` 恒为 `false`；
  `workspaceEntryView` 给出前端视图模型（`invite_gate` / `login` / `forbidden` 均
  `showWorkbench: false`，拒绝时指向 `/api/workspaces/invite-requests` 邀请流程）；
- `server/workspace-invite-store.js`：workspace / 邀请 / 邀请申请的 JSON 落盘与状态机
  （`inviteState` 推导 pending/accepted/revoked/expired，`isProvisioned` 区分 A1 与 A2）；
- `server/routes/workspace-invites.js`：`GET /api/workspaces/:id` 入口裁决路径 +
  `POST /api/workspaces/invite-requests` 邀请流程入口 + owner/admin 邀请管理；`server.js` 已挂载
  该组路由（数据落 `data/workspace-invites.json`）；
- `server/routes/workspace-invites.test.js`（真实 loopback HTTP）、
  `lib/workspace-invite-gate.test.js`（裁决纯逻辑）与
  `server/workspace-invite-store.test.js`（状态机与落盘）覆盖 A1/A2。

但蓝图侧 `us-yz-invite-gated-entry` 没有挂任何活跃/已归档载体 change，也没有
`acceptance.yaml` 场景声明、`scripts/test-yizuo-stories.mjs` 里没有该故事的 A1/A2 场景探针，
实时缺口扫描因此持续把该故事列为无载体故事。本 change 补故事证据载体、场景探针与蓝图双侧登记，
不重复实现邀请门业务逻辑、不改故事正文与 `status: draft`（不手改 verified），也不改历史归档。

另外核对本故事测试面时发现一处既有缺陷：`server/routes/workspace-invites.test.js` 的
「未启认证的本地部署」用例稳定失败（`POST /api/workspaces` 400 `WORKSPACE_OWNER_EMAIL_INVALID`）——
宿主本地部署的合成身份是 `owner@local`（与 `server.js` 的 `ctx.cellUserEmail || "owner@local"`
同口径），而 `lib/workspace-invite-gate.js` 的邮箱正则要求域名带点，把 `owner@local` 误拒。
本包做最小修正：邮箱正则放宽为接受单标签域（`owner@local`），`lib/workspace-invite-gate.test.js`
补 `owner@local` 合法 / `a@b@c` 非法的断言；邀请门裁决与 A1/A2 语义不变。

## What Changes

1. `scripts/test-yizuo-stories.mjs`：新增 `runInviteGateScenario` 探针与
   `us-yz-invite-gated-entry.A1` / `.A2` 两条场景登记，分别以 `--test-name-pattern=^A1|^A2`
   真跑 `server/routes/workspace-invites.test.js` + `lib/workspace-invite-gate.test.js`
   （每条场景 3 条用例：1 条真实 loopback HTTP + 2 条邀请门裁决纯逻辑）。
2. 新增 `openspec/changes/yizuo-invite-gated-entry-evidence/acceptance.yaml`：以
   `command-succeeds` 将 `us-yz-invite-gated-entry.A1` / `.A2` 两条场景绑定到上面的场景探针
   （期望 `pass`）。
3. 新增 `specs/yizuo-invite-gated-entry-evidence/spec.md` 规格增量，锁住 A1/A2 判据：
   未获邀请 -> 403 `WORKSPACE_INVITE_REQUIRED` + `inviteFlow` 邀请流程指针 +
   `ui.workbench: false`（不渲染半截工作台）+ 拒绝体零 workspace 内容；已登录但无该 workspace
   权限 -> 403 `WORKSPACE_FORBIDDEN`（未登录 -> 401 `WORKSPACE_AUTH_REQUIRED`），拒绝体不泄露
   title/ownerEmail/members；以及声明与蓝图双侧登记。
4. 新增 `proposal.md` / `tasks.md` / `tasks.yaml` / `.openspec.yaml`（本 change 载体）。
5. `lib/workspace-invite-gate.js` + `lib/workspace-invite-gate.test.js`：最小修正本地部署合成身份
   `owner@local` 被邮箱校验误拒的既有缺陷（允许单标签域），补两条邮箱校验断言。
6. `product-blueprints/yizuo.yaml`：为 `us-yz-invite-gated-entry` 登记
   `links.changes: [yizuo-invite-gated-entry-evidence]`，version 13→14、updated 置 2026-12-29、
   追加 history v14 说明；故事正文、acceptance 与 `status: draft` 保持不变。

## 判据口径

- A1（未获邀请被明确拒绝并指向邀请流程，不渲染半截工作台）：陌生账号
  `GET /api/workspaces/ws-trial` -> 403、`ok: false`、`code`/`error.code` 均为
  `WORKSPACE_INVITE_REQUIRED`、`error.message` 含「内部试用需邀请」、
  `inviteFlow.requestPath === "/api/workspaces/invite-requests"` 且 `method === "POST"`、
  `workspace === null`、`ui.render === "invite_gate"`、`ui.workbench === false`，响应文本不含
  workspace title 与 ownerEmail；`POST /api/workspaces/invite-requests` 返回 202 pending 申请
  且管理员（admin group）可见、非管理员 403；`GET /api/workspaces` 对被拒账号不列出该 workspace。
- A2（已登录但无该 workspace 权限返回 401/403，不泄露 workspace 内容）：未登录 -> 401
  `WORKSPACE_AUTH_REQUIRED`；在别的 workspace 有权限但对该 workspace 无权限的已登录账号 -> 403
  `WORKSPACE_FORBIDDEN`、`inviteFlow === null`、`workspace === null`、`ui.render === "forbidden"`、
  `ui.workbench === false`，响应文本不含 title / ownerEmail / 成员邮箱；直接访问
  `/api/workspaces/ws-trial/invites` 同样 403 且不泄露成员；owner 本人 200（`role: "owner"`）、
  宿主管理员 200（`role: "admin"`）。
- 本地部署（`authEnabled: false`）：合成身份 `owner@local` 可创建 workspace（201）并进入
  （`via: "local"`），不存在的 workspace 返回 404；`owner@local` 被 `isValidEmail` 接受。
- `node scripts/check-story-acceptance-decl.mjs yizuo-invite-gated-entry-evidence` -> 2 scenario
  declaration(s) valid；`node scripts/check-product-blueprint.mjs --strict
  product-blueprints/yizuo.yaml` -> strict 通过（version 14）。

## 非目标与证据边界

- 不改 `server/routes/workspace-invites.js`、`server/workspace-invite-store.js`、`server.js`
  既有实现（基线已落地，本包复跑确认通过）；`lib/workspace-invite-gate.js` 只改邮箱正则一行与
  对应断言。
- 证据对象是真实 loopback HTTP 路由（`node:http` + `fetch`）与邀请门纯逻辑裁决；仓库既有测试
  约定用假 app 表 + 内存 store 隔离真实数据库与真实线上身份提供方，不覆盖浏览器端到端渲染。
- 不手改蓝图故事 `status` 为 verified；不改历史归档或台账。