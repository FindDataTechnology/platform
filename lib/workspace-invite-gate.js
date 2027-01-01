// lib/workspace-invite-gate.js — 内部试用 workspace 邀请门
// （product-blueprints/yizuo.yaml us-yz-invite-gated-entry 场景 A1/A2）。
//
// 纯逻辑：不含 I/O、不含 HTTP。落盘在 server/workspace-invite-store.js，
// HTTP 面在 server/routes/workspace-invites.js —— 两边都只消费这里的裁决，
// 保证「谁能进 workspace」只有一个判据点。
//
// 判据（来自蓝图验收）：
//   A1 未获邀请的已登录账号尝试进入 workspace
//        → 403 WORKSPACE_INVITE_REQUIRED，message 明确说明内部试用需邀请，
//          响应带 inviteFlow（指向 /api/workspaces/invite-requests 邀请流程），
//          ui.render = "invite_gate" / ui.workbench = false —— 工作台不得半截渲染。
//   A2 未登录 → 401 WORKSPACE_AUTH_REQUIRED；
//      已登录但无该 workspace 权限 → 403 WORKSPACE_FORBIDDEN；
//      两种情况响应体都只有拒绝信息，workspace 恒为 null，不泄露 title/ownerEmail/members。
//
// 身份与权限的三种关系（决定「请去邀请流程」还是「无权限」）：
//   · 未获邀请（provisioned=false）：这个账号在平台里还没有任何 workspace 关系
//       → INVITE_REQUIRED + inviteFlow；
//   · 已获授权但在别的 workspace（provisioned=true，但对本 workspace 无关系）
//       → FORBIDDEN（无 inviteFlow，避免把「能不能申请」当成权限探针）；
//   · 对本 workspace 有 pending/accepted 邀请 → 允许进入（被邀请的账号能进）。

export const WORKSPACE_INVITE_SCHEMA = "workspace-invite-gate/1";

/** 拒绝码：API 响应与场景判据共用同一份字面量。 */
export const INVITE_CODES = Object.freeze({
  AUTH_REQUIRED: "WORKSPACE_AUTH_REQUIRED",
  INVITE_REQUIRED: "WORKSPACE_INVITE_REQUIRED",
  INVITE_EXPIRED: "WORKSPACE_INVITE_EXPIRED",
  INVITE_REVOKED: "WORKSPACE_INVITE_REVOKED",
  FORBIDDEN: "WORKSPACE_FORBIDDEN",
});

/** 邀请状态（由行上的时间戳推导，不单独存一份会漂的 state）。 */
export const INVITE_STATES = Object.freeze({
  PENDING: "pending",
  ACCEPTED: "accepted",
  REVOKED: "revoked",
  EXPIRED: "expired",
});

/** 可被邀请授予的角色：owner 不可被邀请（owner 由创建 workspace 决定）。 */
export const INVITE_ROLES = Object.freeze(["operator", "viewer"]);

export const DEFAULT_INVITE_TTL_MS = 14 * 24 * 60 * 60 * 1000;

/** 邀请流程指针：被邀请门拒绝时，响应体里的 inviteFlow 就是这一份。 */
export const INVITE_FLOW = Object.freeze({
  kind: "invite_request",
  method: "POST",
  requestPath: "/api/workspaces/invite-requests",
  acceptPath: "/api/workspaces/:workspaceId/invites/:inviteId/accept",
  message: "内部试用需邀请：请向 workspace 管理员索取邀请，或提交邀请申请",
  message_en:
    "The internal trial is invite-only: ask the workspace owner for an invite, or request one.",
});

// 单标签域也接受：本地部署的合成身份是 `owner@local`（与 server.js 的
// `ctx.cellUserEmail || "owner@local"` 同口径），不能在这里把它判成非法邮箱。
const EMAIL_RE = /^[^\s@]+@[^\s@]+$/;

/** 邮箱归一：去空白 + 小写（邀请匹配与成员匹配同一口径）。 */
export function normalizeEmail(value) {
  return String(value ?? "").trim().toLowerCase();
}

export function isValidEmail(value) {
  const email = normalizeEmail(value);
  return email.length <= 254 && EMAIL_RE.test(email);
}

/** 邀请行 → 当前状态（revoked > accepted > expired > pending）。 */
export function inviteState(invite, now = Date.now()) {
  if (!invite) return null;
  if (invite.revokedAt != null) return INVITE_STATES.REVOKED;
  if (invite.acceptedAt != null) return INVITE_STATES.ACCEPTED;
  if (invite.expiresAt != null && Number(invite.expiresAt) <= Number(now)) return INVITE_STATES.EXPIRED;
  return INVITE_STATES.PENDING;
}

/** 某个 email 在 workspace 里的既有角色：owner / members[].role / null。 */
export function roleOfMember(workspace, email) {
  const target = normalizeEmail(email);
  if (!workspace || !target) return null;
  if (normalizeEmail(workspace.ownerEmail) === target) return "owner";
  const members = Array.isArray(workspace.members) ? workspace.members : [];
  for (const member of members) {
    const memberEmail = normalizeEmail(typeof member === "string" ? member : member?.email);
    if (memberEmail === target) return String((typeof member === "object" && member?.role) || "viewer");
  }
  return null;
}

function allow({ role, via }) {
  return {
    allowed: true,
    status: 200,
    role: role ?? null,
    via: via ?? null,
    code: null,
    message: null,
    inviteFlow: null,
  };
}

function deny(status, code, message, inviteFlow = null) {
  return {
    allowed: false,
    status,
    role: null,
    via: null,
    code,
    message,
    inviteFlow: inviteFlow ? { ...INVITE_FLOW } : null,
  };
}

/**
 * 唯一的入口裁决。
 *
 * @param {object} input
 * @param {object|null} input.user       当前账号 `{ email, ... }`（未登录为 null）
 * @param {object|null} input.workspace  目标 workspace `{ id, ownerEmail, members }`（不存在为 null）
 * @param {object[]}   input.invites     该 workspace 的邀请行（含所有邮箱；按当前账号邮箱过滤）
 * @param {number}     input.now         时间戳（邀请过期判定）
 * @param {boolean}    input.authEnabled 关闭认证的本地部署不设第二道名单（与宿主其余路由同姿势）
 * @param {boolean}    input.isAdmin     宿主管理员（steward）可进入
 * @param {boolean}    input.provisioned 当前账号是否已在平台内有任何 workspace 关系
 *                                        （owner / member / 已接受邀请）——用于区分 A1 与 A2
 */
export function decideWorkspaceEntry({
  user = null,
  workspace = null,
  invites = [],
  now = Date.now(),
  authEnabled = true,
  isAdmin = false,
  provisioned = false,
} = {}) {
  if (!authEnabled) {
    return allow({ role: "owner", via: "local" });
  }
  const email = normalizeEmail(user?.email);
  if (!email) {
    return deny(401, INVITE_CODES.AUTH_REQUIRED, "需要登录后才能进入 workspace（未登录请求一律 401）");
  }
  if (isAdmin) {
    return allow({ role: "admin", via: "admin" });
  }

  // 不区分「workspace 不存在」与「无权访问」：两者给同一个拒绝，不泄露存在性。
  if (!workspace) {
    if (!provisioned) {
      return deny(
        403,
        INVITE_CODES.INVITE_REQUIRED,
        "内部试用需邀请：未获邀请的账号不能进入 workspace，请通过邀请流程申请",
        INVITE_FLOW,
      );
    }
    return deny(403, INVITE_CODES.FORBIDDEN, "无权访问该 workspace");
  }

  const existing = roleOfMember(workspace, email);
  if (existing) {
    return allow({ role: existing, via: existing === "owner" ? "owner" : "member" });
  }

  const mine = (Array.isArray(invites) ? invites : []).filter(
    (invite) => invite && invite.workspaceId === workspace.id && normalizeEmail(invite.email) === email,
  );
  const accepted = mine.find((invite) => inviteState(invite, now) === INVITE_STATES.ACCEPTED);
  if (accepted) {
    return allow({ role: accepted.role || "viewer", via: "invite_accepted" });
  }
  const pending = mine.find((invite) => inviteState(invite, now) === INVITE_STATES.PENDING);
  if (pending) {
    // 被邀请的账号可以进入（这正是「按邀请进入」）。
    return allow({ role: pending.role || "viewer", via: "invite" });
  }
  const revoked = mine.find((invite) => inviteState(invite, now) === INVITE_STATES.REVOKED);
  if (revoked) {
    return deny(
      403,
      INVITE_CODES.INVITE_REVOKED,
      "邀请已被撤销：内部试用需重新获得邀请才能进入 workspace",
      INVITE_FLOW,
    );
  }
  const expired = mine.find((invite) => inviteState(invite, now) === INVITE_STATES.EXPIRED);
  if (expired) {
    return deny(
      403,
      INVITE_CODES.INVITE_EXPIRED,
      "邀请已过期：内部试用需重新获得邀请才能进入 workspace",
      INVITE_FLOW,
    );
  }

  if (!provisioned) {
    // A1：未获邀请的账号 → 明确拒绝并指向邀请流程。
    return deny(
      403,
      INVITE_CODES.INVITE_REQUIRED,
      "内部试用需邀请：未获邀请的账号不能进入 workspace，请通过邀请流程申请",
      INVITE_FLOW,
    );
  }
  // A2：已登录且已在平台内，但没有这个 workspace 的权限。
  return deny(403, INVITE_CODES.FORBIDDEN, "无权访问该 workspace");
}

/**
 * 拒绝响应体：只有拒绝信息 + 邀请流程指针 + 「不可渲染工作台」标记。
 * workspace 恒为 null —— 任何 workspace 字段都不允许出现在拒绝体里。
 */
export function workspaceDenyBody(decision) {
  const view = workspaceEntryView(decision, { zh: true });
  return {
    ok: false,
    schema: WORKSPACE_INVITE_SCHEMA,
    code: decision?.code ?? INVITE_CODES.FORBIDDEN,
    error: {
      code: decision?.code ?? INVITE_CODES.FORBIDDEN,
      message: decision?.message ?? view.message,
    },
    inviteFlow: decision?.inviteFlow ? { ...decision.inviteFlow } : null,
    workspace: null,
    ui: { render: view.kind, workbench: false },
  };
}

/**
 * 前端渲染的唯一视图模型：allowed=false 时 showWorkbench 必为 false
 * （「不渲染半截工作台」的机读判据），只有 allowed=true 才渲染工作台。
 */
export function workspaceEntryView(decision, { zh = true } = {}) {
  if (decision?.allowed) {
    return {
      kind: "workbench",
      showWorkbench: true,
      role: decision.role ?? null,
      via: decision.via ?? null,
    };
  }
  const code = decision?.code ?? INVITE_CODES.FORBIDDEN;
  if (decision?.status === 401 || code === INVITE_CODES.AUTH_REQUIRED) {
    return {
      kind: "login",
      showWorkbench: false,
      code,
      title: zh ? "请先登录" : "Sign in required",
      message: zh ? "登录后才能进入 workspace。" : "Sign in to enter the workspace.",
      action: null,
    };
  }
  if (
    code === INVITE_CODES.INVITE_REQUIRED ||
    code === INVITE_CODES.INVITE_EXPIRED ||
    code === INVITE_CODES.INVITE_REVOKED
  ) {
    return {
      kind: "invite_gate",
      showWorkbench: false,
      code,
      title: zh ? "内部试用需邀请" : "Internal trial is invite-only",
      message: zh
        ? "这个 workspace 只对被邀请的账号开放。请提交邀请申请，管理员通过后即可进入。"
        : "This workspace is open only to invited accounts. Request an invite and an admin will review it.",
      action: {
        kind: "request_invite",
        label: zh ? "申请邀请" : "Request an invite",
        method: INVITE_FLOW.method,
        path: INVITE_FLOW.requestPath,
      },
    };
  }
  return {
    kind: "forbidden",
    showWorkbench: false,
    code,
    title: zh ? "无权访问该 workspace" : "No access to this workspace",
    message: zh
      ? "当前账号没有该 workspace 的权限，请联系管理员将你加入。"
      : "This account has no permission for this workspace. Ask an admin to add you.",
    action: null,
  };
}