# Tasks: yizuo-invite-gated-entry-evidence

## 1. 故事证据载体与双侧登记

- [x] 1.1 核验既有实现（基线 `1f8035da0d4a670f2376814ca2e5b6579efd91de` 已有，落于 `sprint-20261228-050725` pkt-071 / 提交 `66afcbdea8`）：`lib/workspace-invite-gate.js` 的 `decideWorkspaceEntry` / `INVITE_FLOW` / `INVITE_CODES` / `workspaceDenyBody` / `workspaceEntryView`，`server/workspace-invite-store.js` 的 workspace/邀请/邀请申请落盘状态机，`server/routes/workspace-invites.js` 的 `GET /api/workspaces/:id`、`POST /api/workspaces`、`POST /api/workspaces/invite-requests` 等路由与 `server.js` 挂载；`server/routes/workspace-invites.test.js`、`lib/workspace-invite-gate.test.js`、`server/workspace-invite-store.test.js`
- [x] 1.2 复跑 `node --test lib/workspace-invite-gate.test.js server/workspace-invite-store.test.js server/routes/workspace-invites.test.js`：基线 17/18，暴露既有缺陷「未启认证的本地部署」用例稳定失败（`POST /api/workspaces` 400 `WORKSPACE_OWNER_EMAIL_INVALID`：本地部署合成身份 `owner@local` 被邮箱正则要求域名带点误拒）
- [x] 1.3 最小修正：`lib/workspace-invite-gate.js` 的 `EMAIL_RE` 放宽为接受单标签域（`/^[^\s@]+@[^\s@]+$/`），`lib/workspace-invite-gate.test.js` 补断言 `isValidEmail("owner@local") === true` 与 `isValidEmail("a@b@c") === false`；复跑 18/18 通过
- [x] 1.4 在 `scripts/test-yizuo-stories.mjs` 新增 `runInviteGateScenario` 探针与 `us-yz-invite-gated-entry.A1/.A2` 场景登记（`--test-name-pattern=^A1|^A2` 真跑 `server/routes/workspace-invites.test.js` + `lib/workspace-invite-gate.test.js`，每条场景 3 条用例）
- [x] 1.5 新增 `acceptance.yaml`（A1/A2 两条 `command-succeeds` 场景声明）与 `specs/yizuo-invite-gated-entry-evidence/spec.md` 规格增量（`openspec validate --strict`：Change 'yizuo-invite-gated-entry-evidence' is valid）
- [x] 1.6 新增 `proposal.md` / `tasks.yaml` / `tasks.md` / `.openspec.yaml`（story-evidence 载体 change）
- [x] 1.7 在 `product-blueprints/yizuo.yaml` 为 `us-yz-invite-gated-entry` 登记 `links.changes: [yizuo-invite-gated-entry-evidence]`，version 13→14、updated 置 2026-12-29 并追加 history v14（故事正文、acceptance 与 `status: draft` 保持不变，不手改 verified）

## 2. 验证

- [x] 2.1 运行 `node scripts/test-yizuo-stories.mjs --story us-yz-invite-gated-entry --scenario A1` → `pass us-yz-invite-gated-entry.A1: 未获邀请账号被明确拒绝并指向邀请流程，不渲染半截工作台（A1 用例通过 3 条）`，exit 0
- [x] 2.2 运行 `node scripts/test-yizuo-stories.mjs --story us-yz-invite-gated-entry --scenario A2` → `pass us-yz-invite-gated-entry.A2: 已登录但无 workspace 权限返回 401/403，不泄露 workspace 内容（A2 用例通过 3 条）`，exit 0
- [x] 2.3 运行 `node --test lib/workspace-invite-gate.test.js server/workspace-invite-store.test.js server/routes/workspace-invites.test.js` → `tests 18 / pass 18 / fail 0 / cancelled 0 / skipped 0`，exit 0（修正前 17/18，失败的是「未启认证的本地部署」用例）
- [x] 2.4 通过 `node scripts/check-story-acceptance-decl.mjs yizuo-invite-gated-entry-evidence` → `yizuo-invite-gated-entry-evidence: 2 scenario declaration(s) valid`，exit 0
- [x] 2.5 通过 `node scripts/check-product-blueprint.mjs --strict product-blueprints/yizuo.yaml` → `product-blueprints/yizuo.yaml: OK — 14 story(ies), version 14` + `✔ strict 通过`，exit 0
- [x] 2.6 通过 `openspec validate yizuo-invite-gated-entry-evidence --strict` → `Change 'yizuo-invite-gated-entry-evidence' is valid`，exit 0
- [x] 2.7 `node scripts/tide-blueprint.mjs list --json --product yizuo` 核对 `us-yz-invite-gated-entry`：`changes[0].changeId=yizuo-invite-gated-entry-evidence`、`scenarioCoverage {total:2, declared:2, missing:[]}`、`declaredStatus=draft`、`verdict=draft`、`missingEvidence=[A1,A2]`（证据待 Tide gate 结算，属正常流程），exit 0
- [x] 2.8 `git diff --check` exit 0；`node scripts/check-product-blueprint.mjs changes --strict` 的 20 处违反均为基线既有欠账，0 处涉及本 change

## Workflow follow-up

- 归档时把 `specs/yizuo-invite-gated-entry-evidence/spec.md` 合并到
  `openspec/specs/yizuo-invite-gated-entry-evidence/spec.md`；故事 status 保持 draft，
  由 Tide gate/证据链判定 verified。