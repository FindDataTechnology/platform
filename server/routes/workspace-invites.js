// server/routes/workspace-invites.js — 内部试用 workspace 邀请门 REST 面
// （product-blueprints/yizuo.yaml us-yz-invite-gated-entry 场景 A1/A2）。
//
//   GET  /api/workspaces                                              —— 当前账号可进入的 workspace 列表（被拒的不列出）
//   POST /api/workspaces                                              —— 创建 workspace（owner = 当前账号）
//   GET  /api/workspaces/invite-requests                             —— 邀请申请列表（仅管理员）
//   POST /api/workspaces/invite-requests                             —— 未获邀请账号提交邀请申请（邀请流程入口）
//   GET  /api/workspaces/:id                                         —— workspace 入口路径（邀请门裁决点）
//   GET  /api/workspaces/:id/invites                                 —— 邀请列表（仅 owner / admin）
//   POST /api/workspaces/:id/invites                                 —— 发出邀请（仅 owner / admin）
//   POST /api/workspaces/:id/invites/:inviteId/accept                —— 被邀请账号接受邀请 → 成为成员
//   POST /api/workspaces/:id/invites/:inviteId/revoke                —— 撤销邀请（仅 owner / admin）
//
// 拒绝语义（裁决在 lib/workspace-invite-gate.js，这里只翻 HTTP）：
//   · 未登录 → 401 WORKSPACE_AUTH_REQUIRED
//   · 未获邀请 → 403 WORKSPACE_INVITE_REQUIRED + inviteFlow（指向 /api/workspaces/invite-requests）
//   · 已登录但无该 workspace 权限 → 403 WORKSPACE_FORBIDDEN
//   · 拒绝响应体 workspace 恒为 null、ui.workbench 恒为 false —— 不泄露内容，也不渲染半截工作台。

import {
  INVITE_CODES,
  INVITE_FLOW,
  WORKSPACE_INVITE_SCHEMA,
  decideWorkspaceEntry,
  inviteState,
  normalizeEmail,
  workspaceDenyBody,
} from "../../lib/workspace-invite-gate.js";
import {
  WorkspaceInviteError,
  createWorkspaceInviteStore,
} from "../workspace-invite-store.js";

function inviteView(invite, now) {
  return {
    id: invite.id,
    workspaceId: invite.workspaceId,
    email: invite.email,
    role: invite.role,
    state: inviteState(invite, now),
    invitedBy: invite.invitedBy ?? null,
    createdAt: invite.createdAt,
    expiresAt: invite.expiresAt ?? null,
    acceptedAt: invite.acceptedAt ?? null,
    revokedAt: invite.revokedAt ?? null,
  };
}

function memberView(member) {
  return {
    email: normalizeEmail(member?.email),
    role: String(member?.role || "viewer"),
    addedAt: member?.addedAt ?? null,
    via: member?.via ?? null,
  };
}

export function registerWorkspaceInviteRoutes(ctx = {}) {
  const { app } = ctx;
  if (!app) throw new Error("registerWorkspaceInviteRoutes requires app");
  const store = ctx.workspaceInviteStore ?? createWorkspaceInviteStore({ file: null });
  const authEnabled = ctx.authEnabled === true;
  const now = () => Date.now();

  const callerOf = (req) => {
    if (!authEnabled) {
      return { email: normalizeEmail(ctx.cellUserEmail || "owner@local"), groups: [] };
    }
    const email = normalizeEmail(req.user?.email);
    if (!email) return null;
    return { email, groups: Array.isArray(req.user?.groups) ? req.user.groups : [] };
  };
  const isAdminOf = (req) => {
    if (!authEnabled) return true;
    return ctx.isAdminUser ? ctx.isAdminUser(req.user ?? {}) === true : false;
  };

  const sendInviteError = (res, err) => {
    if (err instanceof WorkspaceInviteError) {
      return res.status(err.status || 400).json({
        ok: false,
        schema: WORKSPACE_INVITE_SCHEMA,
        error: { code: err.code, message: err.message },
      });
    }
    return res.status(500).json({
      ok: false,
      schema: WORKSPACE_INVITE_SCHEMA,
      error: { code: "INTERNAL", message: (err && err.message) || String(err) },
    });
  };

  const sendDeny = (res, decision) => res.status(decision.status || 403).json(workspaceDenyBody(decision));

  /** 入口裁决：唯一的「谁能进这个 workspace」判据。 */
  const entryDecision = (req, workspaceId) => {
    const caller = callerOf(req);
    const workspace = store.getWorkspace(workspaceId);
    const invites = workspace ? store.listInvites(workspace.id) : [];
    return {
      caller,
      workspace,
      decision: decideWorkspaceEntry({
        user: caller,
        workspace,
        invites,
        now: now(),
        authEnabled,
        isAdmin: isAdminOf(req),
        provisioned: caller ? store.isProvisioned(caller.email) : false,
      }),
    };
  };

  /** owner / admin 才能管理邀请；其他账号复用同一种拒绝体（不泄露 workspace 内容）。 */
  const requireWorkspaceAdmin = (req, res, workspaceId) => {
    const { caller, workspace, decision } = entryDecision(req, workspaceId);
    if (!decision.allowed) {
      sendDeny(res, decision);
      return null;
    }
    if (!workspace) {
      sendInviteError(res, new WorkspaceInviteError("WORKSPACE_NOT_FOUND", "workspace 不存在", 404));
      return null;
    }
    if (decision.role !== "owner" && decision.role !== "admin") {
      sendDeny(res, {
        allowed: false,
        status: 403,
        code: INVITE_CODES.FORBIDDEN,
        message: "仅 workspace 所有者或管理员可以管理邀请",
        inviteFlow: null,
      });
      return null;
    }
    return { caller, workspace, decision };
  };

  // 静态路径必须先于 /:id 注册，避免被参数路由吞掉。
  app.post("/api/workspaces/invite-requests", (req, res) => {
    try {
      const caller = callerOf(req);
      if (!caller) {
        return sendDeny(res, decideWorkspaceEntry({ user: null, authEnabled }));
      }
      const body = req.body ?? {};
      const request = store.createInviteRequest({
        email: caller.email,
        workspaceId: body.workspaceId ?? null,
        note: body.note ?? "",
      });
      res.status(202).json({
        ok: true,
        schema: WORKSPACE_INVITE_SCHEMA,
        request,
        inviteFlow: { ...INVITE_FLOW },
      });
    } catch (err) {
      sendInviteError(res, err);
    }
  });

  app.get("/api/workspaces/invite-requests", (req, res) => {
    try {
      const caller = callerOf(req);
      if (!caller) return sendDeny(res, decideWorkspaceEntry({ user: null, authEnabled }));
      if (!isAdminOf(req)) {
        return sendDeny(res, {
          allowed: false,
          status: 403,
          code: INVITE_CODES.FORBIDDEN,
          message: "仅管理员可以查看邀请申请",
          inviteFlow: null,
        });
      }
      res.json({
        ok: true,
        schema: WORKSPACE_INVITE_SCHEMA,
        requests: store.listInviteRequests(),
      });
    } catch (err) {
      sendInviteError(res, err);
    }
  });

  app.get("/api/workspaces", (req, res) => {
    try {
      const caller = callerOf(req);
      if (!caller) return sendDeny(res, decideWorkspaceEntry({ user: null, authEnabled }));
      const provisioned = store.isProvisioned(caller.email);
      const workspaces = [];
      for (const workspace of store.listWorkspaces()) {
        const decision = decideWorkspaceEntry({
          user: caller,
          workspace,
          invites: store.listInvites(workspace.id),
          now: now(),
          authEnabled,
          isAdmin: isAdminOf(req),
          provisioned,
        });
        if (!decision.allowed) continue;
        workspaces.push({
          id: workspace.id,
          title: workspace.title,
          ownerEmail: workspace.ownerEmail,
          role: decision.role,
          via: decision.via,
        });
      }
      res.json({ ok: true, schema: WORKSPACE_INVITE_SCHEMA, workspaces });
    } catch (err) {
      sendInviteError(res, err);
    }
  });

  app.post("/api/workspaces", (req, res) => {
    try {
      const caller = callerOf(req);
      if (!caller) return sendDeny(res, decideWorkspaceEntry({ user: null, authEnabled }));
      const body = req.body ?? {};
      const workspace = store.createWorkspace({
        id: body.id ?? null,
        title: body.title ?? null,
        ownerEmail: caller.email,
      });
      res.status(201).json({
        ok: true,
        schema: WORKSPACE_INVITE_SCHEMA,
        workspace: {
          ...workspace,
          members: (workspace.members ?? []).map(memberView),
          role: "owner",
          via: "owner",
        },
        ui: { render: "workbench", workbench: true },
      });
    } catch (err) {
      sendInviteError(res, err);
    }
  });

  // workspace 入口路径：A1/A2 的裁决点。
  app.get("/api/workspaces/:id", (req, res) => {
    try {
      const { decision, workspace } = entryDecision(req, req.params.id);
      if (!decision.allowed) return sendDeny(res, decision);
      if (!workspace) {
        throw new WorkspaceInviteError("WORKSPACE_NOT_FOUND", "workspace 不存在", 404);
      }
      res.json({
        ok: true,
        schema: WORKSPACE_INVITE_SCHEMA,
        workspace: {
          id: workspace.id,
          title: workspace.title,
          ownerEmail: workspace.ownerEmail,
          role: decision.role,
          via: decision.via,
          members: (workspace.members ?? []).map(memberView),
        },
        ui: { render: "workbench", workbench: true },
      });
    } catch (err) {
      sendInviteError(res, err);
    }
  });

  app.get("/api/workspaces/:id/invites", (req, res) => {
    try {
      const gate = requireWorkspaceAdmin(req, res, req.params.id);
      if (!gate) return;
      const at = now();
      res.json({
        ok: true,
        schema: WORKSPACE_INVITE_SCHEMA,
        invites: store.listInvites(gate.workspace.id).map((invite) => inviteView(invite, at)),
      });
    } catch (err) {
      sendInviteError(res, err);
    }
  });

  app.post("/api/workspaces/:id/invites", (req, res) => {
    try {
      const gate = requireWorkspaceAdmin(req, res, req.params.id);
      if (!gate) return;
      const body = req.body ?? {};
      const invite = store.createInvite({
        workspaceId: gate.workspace.id,
        email: body.email,
        role: body.role ?? "viewer",
        invitedBy: gate.caller.email,
        ttlMs: body.ttlMs,
      });
      res.status(201).json({
        ok: true,
        schema: WORKSPACE_INVITE_SCHEMA,
        invite: inviteView(invite, now()),
        inviteFlow: { ...INVITE_FLOW },
      });
    } catch (err) {
      sendInviteError(res, err);
    }
  });

  app.post("/api/workspaces/:id/invites/:inviteId/accept", (req, res) => {
    try {
      const caller = callerOf(req);
      if (!caller) return sendDeny(res, decideWorkspaceEntry({ user: null, authEnabled }));
      const { invite, member } = store.acceptInvite({
        workspaceId: req.params.id,
        inviteId: req.params.inviteId,
        email: caller.email,
      });
      res.json({
        ok: true,
        schema: WORKSPACE_INVITE_SCHEMA,
        invite: inviteView(invite, now()),
        member: memberView(member),
      });
    } catch (err) {
      sendInviteError(res, err);
    }
  });

  app.post("/api/workspaces/:id/invites/:inviteId/revoke", (req, res) => {
    try {
      const gate = requireWorkspaceAdmin(req, res, req.params.id);
      if (!gate) return;
      const invite = store.revokeInvite({
        workspaceId: gate.workspace.id,
        inviteId: req.params.inviteId,
      });
      res.json({
        ok: true,
        schema: WORKSPACE_INVITE_SCHEMA,
        invite: inviteView(invite, now()),
      });
    } catch (err) {
      sendInviteError(res, err);
    }
  });
}