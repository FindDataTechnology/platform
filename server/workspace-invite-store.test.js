// server/workspace-invite-store —— workspace / 邀请 / 邀请申请的 JSON 落盘与状态机
// （product-blueprints/yizuo.yaml us-yz-invite-gated-entry）。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createWorkspaceInviteStore, WorkspaceInviteError } from "./workspace-invite-store.js";

function tmpFile(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "workspace-invites-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, "data", "workspace-invites.json");
}

test("createWorkspace / createInvite / acceptInvite / revokeInvite 状态机", (t) => {
  let now = 1_800_000_000_000;
  const store = createWorkspaceInviteStore({ file: tmpFile(t), now: () => now });
  const ws = store.createWorkspace({ id: "ws-trial", title: "内部试用", ownerEmail: " Owner@Example.com " });
  assert.equal(ws.id, "ws-trial");
  assert.equal(ws.ownerEmail, "owner@example.com");
  assert.equal(ws.ownerEmail, store.getWorkspace("ws-trial").ownerEmail);
  assert.equal(store.isProvisioned("owner@example.com"), true);
  assert.equal(store.isProvisioned("stranger@example.com"), false);

  assert.throws(() => store.createWorkspace({ id: "ws-trial", ownerEmail: "x@example.com" }), /已存在/);

  const invite = store.createInvite({ workspaceId: "ws-trial", email: "Invitee@Example.com", role: "viewer", invitedBy: "owner@example.com" });
  assert.equal(invite.email, "invitee@example.com");
  assert.equal(invite.role, "viewer");
  assert.equal(invite.acceptedAt, undefined);
  assert.equal(invite.expiresAt, now + 14 * 24 * 3600 * 1000);
  // 幂等：同邮箱同 workspace 的 pending 邀请不重复发
  const again = store.createInvite({ workspaceId: "ws-trial", email: "invitee@example.com" });
  assert.equal(again.id, invite.id);
  // 已经是 owner 的账号不能再被邀请
  assert.throws(() => store.createInvite({ workspaceId: "ws-trial", email: "owner@example.com" }), (e) => e instanceof WorkspaceInviteError && e.code === "ALREADY_MEMBER");
  // 不能邀请成 owner；非法邮箱报 400
  assert.throws(() => store.createInvite({ workspaceId: "ws-trial", email: "a@b.com", role: "owner" }), (e) => e.code === "INVITE_ROLE_INVALID");
  assert.throws(() => store.createInvite({ workspaceId: "ws-trial", email: "nope" }), (e) => e.code === "INVITE_EMAIL_INVALID" && e.status === 400);

  // 别的邮箱不能接受该邀请
  assert.throws(() => store.acceptInvite({ workspaceId: "ws-trial", inviteId: invite.id, email: "other@example.com" }), (e) => e.code === "INVITE_FORBIDDEN" && e.status === 403);

  now += 1000;
  const accepted = store.acceptInvite({ workspaceId: "ws-trial", inviteId: invite.id, email: "invitee@example.com" });
  assert.equal(accepted.invite.email, "invitee@example.com");
  assert.equal(accepted.member.role, "viewer");
  assert.equal(store.getWorkspace("ws-trial").members.length, 1);
  assert.equal(store.isProvisioned("invitee@example.com"), true);
  // 接受后的邀请不能再撤销
  assert.throws(() => store.revokeInvite({ workspaceId: "ws-trial", inviteId: invite.id }), (e) => e.code === "INVITE_ALREADY_ACCEPTED");
});

test("邀请过期后不能接受，撤销后状态为 revoked", (t) => {
  let now = 1_800_000_000_000;
  const store = createWorkspaceInviteStore({ file: tmpFile(t), now: () => now });
  store.createWorkspace({ id: "ws-a", ownerEmail: "owner@example.com" });
  const shortLived = store.createInvite({ workspaceId: "ws-a", email: "late@example.com", ttlMs: 1000 });
  const revoked = store.createInvite({ workspaceId: "ws-a", email: "revoked@example.com" });
  assert.equal(store.revokeInvite({ workspaceId: "ws-a", inviteId: revoked.id }).revokedAt, now);
  now += 5000;
  assert.throws(() => store.acceptInvite({ workspaceId: "ws-a", inviteId: shortLived.id, email: "late@example.com" }), (e) => e.code === "INVITE_EXPIRED" && e.status === 409);
  assert.throws(() => store.acceptInvite({ workspaceId: "ws-a", inviteId: revoked.id, email: "revoked@example.com" }), (e) => e.code === "INVITE_REVOKED" && e.status === 409);
  // 过期后可重新发邀请
  const fresh = store.createInvite({ workspaceId: "ws-a", email: "late@example.com" });
  assert.notEqual(fresh.id, shortLived.id);
});

test("邀请申请（邀请流程入口）：幂等 pending，管理员可列出", (t) => {
  const store = createWorkspaceInviteStore({ file: tmpFile(t), now: () => 1_800_000_000_000 });
  const first = store.createInviteRequest({ email: "Stranger@Example.com", workspaceId: "ws-trial", note: "内部试用申请" });
  assert.equal(first.email, "stranger@example.com");
  assert.equal(first.state, "pending");
  assert.equal(first.workspaceId, "ws-trial");
  const again = store.createInviteRequest({ email: "stranger@example.com", workspaceId: "ws-trial" });
  assert.equal(again.id, first.id);
  assert.equal(store.listInviteRequests({ state: "pending" }).length, 1);
  assert.throws(() => store.createInviteRequest({ email: "nope" }), (e) => e.code === "INVITE_EMAIL_INVALID");
});

test("落盘跨实例可读：重开 store 仍见 workspace / 邀请 / 申请", (t) => {
  const file = tmpFile(t);
  const a = createWorkspaceInviteStore({ file, now: () => 1_800_000_000_000 });
  a.createWorkspace({ id: "ws-disk", title: "落盘 workspace", ownerEmail: "owner@example.com" });
  const invite = a.createInvite({ workspaceId: "ws-disk", email: "invitee@example.com" });
  a.createInviteRequest({ email: "stranger@example.com", workspaceId: "ws-disk" });

  const b = createWorkspaceInviteStore({ file });
  assert.equal(b.getWorkspace("ws-disk").title, "落盘 workspace");
  assert.equal(b.listInvites("ws-disk").length, 1);
  assert.equal(b.listInvites("ws-disk")[0].id, invite.id);
  assert.equal(b.listInviteRequests().length, 1);
  assert.ok(fs.existsSync(file));
});