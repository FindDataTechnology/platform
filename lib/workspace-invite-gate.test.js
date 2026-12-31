// lib/workspace-invite-gate —— 内部试用 workspace 邀请门纯逻辑
// （product-blueprints/yizuo.yaml us-yz-invite-gated-entry 场景 A1/A2）。
import test from "node:test";
import assert from "node:assert/strict";
import {
  INVITE_CODES,
  INVITE_FLOW,
  INVITE_STATES,
  decideWorkspaceEntry,
  inviteState,
  isValidEmail,
  normalizeEmail,
  roleOfMember,
  workspaceDenyBody,
  workspaceEntryView,
} from "./workspace-invite-gate.js";

const NOW = 1_800_000_000_000;
const WS = {
  id: "ws-trial",
  title: "内部试用 workspace",
  ownerEmail: "owner@example.com",
  members: [{ email: "mate@example.com", role: "operator" }],
};

test("A1：未获邀请的已登录账号 → 403 WORKSPACE_INVITE_REQUIRED，指向邀请流程，工作台不渲染", () => {
  const decision = decideWorkspaceEntry({
    user: { email: "stranger@example.com" },
    workspace: WS,
    invites: [],
    now: NOW,
    authEnabled: true,
    provisioned: false,
  });
  assert.equal(decision.allowed, false);
  assert.equal(decision.status, 403);
  assert.equal(decision.code, INVITE_CODES.INVITE_REQUIRED);
  assert.match(decision.message, /邀请/);
  assert.ok(decision.inviteFlow, "拒绝必须带 inviteFlow 指针");
  assert.equal(decision.inviteFlow.requestPath, "/api/workspaces/invite-requests");
  assert.equal(decision.inviteFlow.requestPath, INVITE_FLOW.requestPath);

  const body = workspaceDenyBody(decision);
  assert.equal(body.ok, false);
  assert.equal(body.code, INVITE_CODES.INVITE_REQUIRED);
  assert.equal(body.error.code, INVITE_CODES.INVITE_REQUIRED);
  assert.match(body.error.message, /内部试用需邀请/);
  assert.equal(body.inviteFlow.requestPath, "/api/workspaces/invite-requests");
  assert.equal(body.workspace, null, "拒绝体不得携带 workspace 内容");
  assert.equal(body.ui.render, "invite_gate");
  assert.equal(body.ui.workbench, false, "未获邀请时不得渲染工作台");

  const view = workspaceEntryView(decision, { zh: true });
  assert.equal(view.kind, "invite_gate");
  assert.equal(view.showWorkbench, false);
  assert.equal(view.action.kind, "request_invite");
  assert.equal(view.action.path, "/api/workspaces/invite-requests");
  assert.equal(view.showWorkbench, body.ui.workbench);
});

test("A1：拒绝体不含 workspace 任何字段（title/ownerEmail/members 均不泄露）", () => {
  for (const decision of [
    decideWorkspaceEntry({ user: null, workspace: WS, now: NOW, authEnabled: true }),
    decideWorkspaceEntry({ user: { email: "stranger@example.com" }, workspace: WS, now: NOW, provisioned: false }),
    decideWorkspaceEntry({ user: { email: "stranger@example.com" }, workspace: null, now: NOW, provisioned: false }),
  ]) {
    const body = workspaceDenyBody(decision);
    assert.equal(body.workspace, null);
    const text = JSON.stringify(body);
    assert.equal(text.includes("内部试用 workspace"), false, "拒绝体泄露了 workspace title");
    assert.equal(text.includes("owner@example.com"), false, "拒绝体泄露了 ownerEmail");
    assert.equal(text.includes("mate@example.com"), false, "拒绝体泄露了 members");
    assert.equal(body.ui.workbench, false);
  }
});

test("A2：未登录 → 401 WORKSPACE_AUTH_REQUIRED（无 workspace 内容）", () => {
  const decision = decideWorkspaceEntry({ user: null, workspace: WS, now: NOW, authEnabled: true });
  assert.equal(decision.allowed, false);
  assert.equal(decision.status, 401);
  assert.equal(decision.code, INVITE_CODES.AUTH_REQUIRED);
  assert.equal(decision.inviteFlow, null);
  const body = workspaceDenyBody(decision);
  assert.equal(body.error.code, INVITE_CODES.AUTH_REQUIRED);
  assert.equal(body.workspace, null);
  assert.equal(body.ui.workbench, false);
  const view = workspaceEntryView(decision);
  assert.equal(view.kind, "login");
  assert.equal(view.showWorkbench, false);
});

test("A2：已登录但无该 workspace 权限 → 403 WORKSPACE_FORBIDDEN，不指向邀请流程、不泄露内容", () => {
  const decision = decideWorkspaceEntry({
    user: { email: "other@example.com" },
    workspace: WS,
    invites: [],
    now: NOW,
    authEnabled: true,
    provisioned: true, // 在别的 workspace 有权限，但对这个没有
  });
  assert.equal(decision.allowed, false);
  assert.equal(decision.status, 403);
  assert.equal(decision.code, INVITE_CODES.FORBIDDEN);
  assert.equal(decision.inviteFlow, null);
  const body = workspaceDenyBody(decision);
  assert.equal(body.code, INVITE_CODES.FORBIDDEN);
  assert.equal(body.inviteFlow, null);
  assert.equal(body.workspace, null);
  assert.equal(body.ui.render, "forbidden");
  assert.equal(body.ui.workbench, false);
  assert.equal(JSON.stringify(body).includes("owner@example.com"), false);
  const view = workspaceEntryView(decision);
  assert.equal(view.kind, "forbidden");
  assert.equal(view.showWorkbench, false);
});

test("owner / 既有成员 / 被邀请账号 → 允许进入；角色与途径正确", () => {
  const owner = decideWorkspaceEntry({ user: { email: "Owner@Example.com " }, workspace: WS, now: NOW });
  assert.equal(owner.allowed, true);
  assert.equal(owner.role, "owner");
  assert.equal(owner.via, "owner");
  assert.equal(workspaceEntryView(owner).kind, "workbench");
  assert.equal(workspaceEntryView(owner).showWorkbench, true);

  const member = decideWorkspaceEntry({ user: { email: "mate@example.com" }, workspace: WS, now: NOW });
  assert.equal(member.allowed, true);
  assert.equal(member.role, "operator");
  assert.equal(member.via, "member");

  const pendingInvite = {
    id: "inv_1",
    workspaceId: WS.id,
    email: "invited@example.com",
    role: "viewer",
    createdAt: NOW - 1000,
    expiresAt: NOW + 60_000,
  };
  const invited = decideWorkspaceEntry({
    user: { email: "invited@example.com" },
    workspace: WS,
    invites: [pendingInvite],
    now: NOW,
  });
  assert.equal(invited.allowed, true, "被邀请的账号可以进入 workspace");
  assert.equal(invited.role, "viewer");
  assert.equal(invited.via, "invite");

  const accepted = decideWorkspaceEntry({
    user: { email: "invited@example.com" },
    workspace: WS,
    invites: [{ ...pendingInvite, acceptedAt: NOW - 500 }],
    now: NOW,
  });
  assert.equal(accepted.allowed, true);
  assert.equal(accepted.via, "invite_accepted");
});

test("邀请过期 / 被撤销 → 403 且仍指向邀请流程；别的邮箱的邀请不生效", () => {
  const base = { id: "inv_2", workspaceId: WS.id, email: "late@example.com", role: "viewer", createdAt: NOW - 10 };
  const expired = decideWorkspaceEntry({
    user: { email: "late@example.com" },
    workspace: WS,
    invites: [{ ...base, expiresAt: NOW - 1 }],
    now: NOW,
  });
  assert.equal(expired.allowed, false);
  assert.equal(expired.status, 403);
  assert.equal(expired.code, INVITE_CODES.INVITE_EXPIRED);
  assert.equal(expired.inviteFlow.requestPath, "/api/workspaces/invite-requests");

  const revoked = decideWorkspaceEntry({
    user: { email: "late@example.com" },
    workspace: WS,
    invites: [{ ...base, revokedAt: NOW - 1 }],
    now: NOW,
  });
  assert.equal(revoked.allowed, false);
  assert.equal(revoked.code, INVITE_CODES.INVITE_REVOKED);
  assert.equal(revoked.inviteFlow.requestPath, "/api/workspaces/invite-requests");

  const otherEmail = decideWorkspaceEntry({
    user: { email: "someone-else@example.com" },
    workspace: WS,
    invites: [{ ...base, expiresAt: NOW + 60_000 }],
    now: NOW,
    provisioned: true,
  });
  assert.equal(otherEmail.allowed, false, "别的邮箱的邀请不能让当前账号进入");
  assert.equal(otherEmail.code, INVITE_CODES.FORBIDDEN);
});

test("workspace 不存在与无权限同口径拒绝（不泄露存在性）", () => {
  const uninvited = decideWorkspaceEntry({ user: { email: "x@example.com" }, workspace: null, now: NOW });
  assert.equal(uninvited.allowed, false);
  assert.equal(uninvited.status, 403);
  assert.equal(uninvited.code, INVITE_CODES.INVITE_REQUIRED);
  const provisioned = decideWorkspaceEntry({
    user: { email: "x@example.com" },
    workspace: null,
    now: NOW,
    provisioned: true,
  });
  assert.equal(provisioned.code, INVITE_CODES.FORBIDDEN);
});

test("宿主管理员与未启认证的本地部署：按宿主既有姿势允许进入", () => {
  const admin = decideWorkspaceEntry({ user: { email: "steward@example.com" }, workspace: WS, now: NOW, isAdmin: true });
  assert.equal(admin.allowed, true);
  assert.equal(admin.role, "admin");
  assert.equal(admin.via, "admin");

  const local = decideWorkspaceEntry({ user: null, workspace: null, authEnabled: false });
  assert.equal(local.allowed, true);
  assert.equal(local.via, "local");
  assert.equal(workspaceEntryView(local).showWorkbench, true);
});

test("邮箱归一与邀请状态推导", () => {
  assert.equal(normalizeEmail("  Foo@Bar.COM "), "foo@bar.com");
  assert.equal(isValidEmail("foo@bar.com"), true);
  assert.equal(isValidEmail("owner@local"), true, "本地部署的合成身份 owner@local 必须被接受");
  assert.equal(isValidEmail("not-an-email"), false);
  assert.equal(isValidEmail("a@b@c"), false);
  assert.equal(roleOfMember(WS, "MATÉ"), null);
  assert.equal(roleOfMember(WS, " MATE@EXAMPLE.COM "), "operator");
  assert.equal(inviteState({ expiresAt: NOW }, NOW), INVITE_STATES.EXPIRED);
  assert.equal(inviteState({ expiresAt: NOW + 1 }, NOW), INVITE_STATES.PENDING);
  assert.equal(inviteState({ acceptedAt: NOW }, NOW), INVITE_STATES.ACCEPTED);
  assert.equal(inviteState({ acceptedAt: NOW, revokedAt: NOW }, NOW), INVITE_STATES.REVOKED);
});