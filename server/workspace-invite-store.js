// server/workspace-invite-store.js — workspace / 邀请 / 邀请申请 的 JSON 落盘
// （product-blueprints/yizuo.yaml us-yz-invite-gated-entry）。
//
// 与 mp-bindings.json / fleet-machines.json 同一约定：单个 JSON 文件放在
// 部署的 data 目录下，写入走「临时文件 + rename」原子替换。store 本身不做
// 鉴权裁决——谁能进、谁能管理邀请，全部由 lib/workspace-invite-gate.js 判，
// 这里只负责记录与查询。
//
// 行形状：
//   workspace = { id, title, ownerEmail, members: [{ email, role, addedAt, via, inviteId? }], createdAt }
//   invite    = { id, workspaceId, email, role, invitedBy, createdAt, expiresAt, acceptedAt?, revokedAt? }
//   request   = { id, email, workspaceId, note, state: "pending", createdAt }

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import {
  DEFAULT_INVITE_TTL_MS,
  INVITE_ROLES,
  INVITE_STATES,
  inviteState,
  isValidEmail,
  normalizeEmail,
  roleOfMember,
} from "../lib/workspace-invite-gate.js";

export const WORKSPACE_INVITE_STORE_SCHEMA = "workspace-invites/1";

const WORKSPACE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$/;

export class WorkspaceInviteError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = "WorkspaceInviteError";
    this.code = code;
    this.status = status;
  }
  toJSON() {
    return { code: this.code, message: this.message };
  }
}

function emptyState() {
  return { schema: WORKSPACE_INVITE_STORE_SCHEMA, workspaces: {}, invites: {}, requests: {} };
}

function randomId(prefix, bytes = 6) {
  return `${prefix}_${crypto.randomBytes(bytes).toString("hex")}`;
}

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

export function createWorkspaceInviteStore({ file = null, now = () => Date.now() } = {}) {
  let state = emptyState();

  if (file && fs.existsSync(file)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      state = {
        schema: WORKSPACE_INVITE_STORE_SCHEMA,
        workspaces: parsed?.workspaces && typeof parsed.workspaces === "object" ? parsed.workspaces : {},
        invites: parsed?.invites && typeof parsed.invites === "object" ? parsed.invites : {},
        requests: parsed?.requests && typeof parsed.requests === "object" ? parsed.requests : {},
      };
    } catch {
      // 损坏的旁路文件不让宿主起不来：按空状态继续，下一次写入会覆盖。
      state = emptyState();
    }
  }

  function persist() {
    if (!file) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
    fs.renameSync(tmp, file);
  }

  function requireWorkspace(workspaceId) {
    const workspace = state.workspaces[String(workspaceId ?? "")] ?? null;
    if (!workspace) {
      throw new WorkspaceInviteError("WORKSPACE_NOT_FOUND", "workspace 不存在", 404);
    }
    return workspace;
  }

  function createWorkspace({ id = null, title = null, ownerEmail } = {}) {
    const email = normalizeEmail(ownerEmail);
    if (!isValidEmail(email)) {
      throw new WorkspaceInviteError("WORKSPACE_OWNER_EMAIL_INVALID", "workspace 所有者邮箱不合法", 400);
    }
    let workspaceId = id == null || String(id).trim() === "" ? `ws_${crypto.randomBytes(4).toString("hex")}` : String(id).trim();
    if (!WORKSPACE_ID_RE.test(workspaceId)) {
      throw new WorkspaceInviteError("WORKSPACE_ID_INVALID", "workspace id 只允许字母数字与 . _ -（2-64 字符）", 400);
    }
    if (state.workspaces[workspaceId]) {
      throw new WorkspaceInviteError("WORKSPACE_EXISTS", `workspace ${workspaceId} 已存在`, 409);
    }
    const at = now();
    const workspace = {
      id: workspaceId,
      title: String(title ?? "").trim() || workspaceId,
      ownerEmail: email,
      members: [],
      createdAt: at,
    };
    state.workspaces[workspaceId] = workspace;
    persist();
    return clone(workspace);
  }

  function getWorkspace(workspaceId) {
    return clone(state.workspaces[String(workspaceId ?? "")] ?? null);
  }

  function listWorkspaces() {
    return Object.values(state.workspaces).map(clone);
  }

  /** 当前账号在平台内是否已有任何 workspace 关系（owner / member / 已接受邀请）。 */
  function isProvisioned(email) {
    const target = normalizeEmail(email);
    if (!target) return false;
    for (const workspace of Object.values(state.workspaces)) {
      if (roleOfMember(workspace, target)) return true;
    }
    for (const invite of Object.values(state.invites)) {
      if (normalizeEmail(invite.email) === target && inviteState(invite, now()) === INVITE_STATES.ACCEPTED) {
        return true;
      }
    }
    return false;
  }

  function listInvites(workspaceId) {
    return Object.values(state.invites)
      .filter((invite) => invite.workspaceId === workspaceId)
      .sort((a, b) => a.createdAt - b.createdAt)
      .map(clone);
  }

  function getInvite(inviteId) {
    return clone(state.invites[String(inviteId ?? "")] ?? null);
  }

  function createInvite({
    workspaceId,
    email,
    role = "viewer",
    invitedBy = null,
    ttlMs = DEFAULT_INVITE_TTL_MS,
  } = {}) {
    const workspace = requireWorkspace(workspaceId);
    const target = normalizeEmail(email);
    if (!isValidEmail(target)) {
      throw new WorkspaceInviteError("INVITE_EMAIL_INVALID", "被邀请邮箱不合法", 400);
    }
    const wantedRole = String(role || "viewer").trim();
    if (!INVITE_ROLES.includes(wantedRole)) {
      throw new WorkspaceInviteError("INVITE_ROLE_INVALID", `可邀请角色只有：${INVITE_ROLES.join(" / ")}`, 400);
    }
    if (roleOfMember(workspace, target)) {
      throw new WorkspaceInviteError("ALREADY_MEMBER", "该账号已是 workspace 成员或所有者", 409);
    }
    const at = now();
    const existing = Object.values(state.invites).find(
      (invite) =>
        invite.workspaceId === workspace.id &&
        normalizeEmail(invite.email) === target &&
        inviteState(invite, at) === INVITE_STATES.PENDING,
    );
    if (existing) return clone(existing);

    const invite = {
      id: randomId("inv"),
      workspaceId: workspace.id,
      email: target,
      role: wantedRole,
      invitedBy: normalizeEmail(invitedBy) || normalizeEmail(workspace.ownerEmail),
      createdAt: at,
      expiresAt: at + Math.max(1, Number(ttlMs) || DEFAULT_INVITE_TTL_MS),
    };
    state.invites[invite.id] = invite;
    persist();
    return clone(invite);
  }

  function acceptInvite({ workspaceId, inviteId, email } = {}) {
    const workspace = requireWorkspace(workspaceId);
    const invite = state.invites[String(inviteId ?? "")] ?? null;
    if (!invite || invite.workspaceId !== workspace.id) {
      throw new WorkspaceInviteError("INVITE_NOT_FOUND", "邀请不存在", 404);
    }
    const stateName = inviteState(invite, now());
    if (stateName === INVITE_STATES.REVOKED) {
      throw new WorkspaceInviteError("INVITE_REVOKED", "邀请已被撤销", 409);
    }
    if (stateName === INVITE_STATES.EXPIRED) {
      throw new WorkspaceInviteError("INVITE_EXPIRED", "邀请已过期", 409);
    }
    if (normalizeEmail(email) !== normalizeEmail(invite.email)) {
      throw new WorkspaceInviteError("INVITE_FORBIDDEN", "该邀请不属于当前账号", 403);
    }
    if (stateName !== INVITE_STATES.ACCEPTED) {
      invite.acceptedAt = now();
      invite.state = INVITE_STATES.ACCEPTED;
    }
    workspace.members = Array.isArray(workspace.members) ? workspace.members : [];
    let member = workspace.members.find((m) => normalizeEmail(m?.email) === normalizeEmail(invite.email)) ?? null;
    if (!member) {
      member = {
        email: normalizeEmail(invite.email),
        role: invite.role || "viewer",
        addedAt: now(),
        via: "invite",
        inviteId: invite.id,
      };
      workspace.members.push(member);
    }
    persist();
    return { invite: clone(invite), member: clone(member) };
  }

  function revokeInvite({ workspaceId, inviteId } = {}) {
    const workspace = requireWorkspace(workspaceId);
    const invite = state.invites[String(inviteId ?? "")] ?? null;
    if (!invite || invite.workspaceId !== workspace.id) {
      throw new WorkspaceInviteError("INVITE_NOT_FOUND", "邀请不存在", 404);
    }
    const stateName = inviteState(invite, now());
    if (stateName === INVITE_STATES.ACCEPTED) {
      throw new WorkspaceInviteError("INVITE_ALREADY_ACCEPTED", "邀请已被接受，不能再撤销", 409);
    }
    if (stateName !== INVITE_STATES.REVOKED) {
      invite.revokedAt = now();
      invite.state = INVITE_STATES.REVOKED;
      persist();
    }
    return clone(invite);
  }

  function createInviteRequest({ email, workspaceId = null, note = "" } = {}) {
    const target = normalizeEmail(email);
    if (!isValidEmail(target)) {
      throw new WorkspaceInviteError("INVITE_EMAIL_INVALID", "申请邮箱不合法", 400);
    }
    const wantedWorkspace = workspaceId == null || String(workspaceId).trim() === "" ? null : String(workspaceId).trim();
    const existing = Object.values(state.requests).find(
      (req) => normalizeEmail(req.email) === target && req.workspaceId === wantedWorkspace && req.state === "pending",
    );
    if (existing) return clone(existing);
    const request = {
      id: randomId("invreq"),
      email: target,
      workspaceId: wantedWorkspace,
      note: String(note ?? "").slice(0, 500),
      state: "pending",
      createdAt: now(),
    };
    state.requests[request.id] = request;
    persist();
    return clone(request);
  }

  function listInviteRequests({ state: wantedState = null } = {}) {
    return Object.values(state.requests)
      .filter((req) => !wantedState || req.state === wantedState)
      .sort((a, b) => a.createdAt - b.createdAt)
      .map(clone);
  }

  return {
    snapshot: () => clone(state),
    createWorkspace,
    getWorkspace,
    listWorkspaces,
    isProvisioned,
    createInvite,
    listInvites,
    getInvite,
    acceptInvite,
    revokeInvite,
    createInviteRequest,
    listInviteRequests,
  };
}