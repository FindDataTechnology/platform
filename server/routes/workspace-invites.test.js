// server/routes/workspace-invites —— 内部试用 workspace 邀请门 REST 面
// （product-blueprints/yizuo.yaml us-yz-invite-gated-entry 场景 A1/A2）。
//
// 真实 loopback HTTP（node:http）+ 按注册顺序匹配的假 app 表：判的是
// 「HTTP 状态 / 响应体 / 泄露与否」这一层，不 mock 裁决逻辑。
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { registerWorkspaceInviteRoutes } from "./workspace-invites.js";
import { createWorkspaceInviteStore } from "../workspace-invite-store.js";
import { INVITE_CODES, WORKSPACE_INVITE_SCHEMA } from "../../lib/workspace-invite-gate.js";

function boot({ authEnabled = true } = {}) {
  const routes = [];
  const app = {
    get: (pattern, handler) => routes.push({ method: "GET", pattern, handler }),
    post: (pattern, handler) => routes.push({ method: "POST", pattern, handler }),
  };
  const store = createWorkspaceInviteStore({ file: null });
  registerWorkspaceInviteRoutes({
    app,
    authEnabled,
    cellUserEmail: "owner@local",
    isAdminUser: (user) => Array.isArray(user?.groups) && user.groups.includes("admin"),
    workspaceInviteStore: store,
  });

  const match = (method, pathname) => {
    const parts = pathname.split("/");
    for (const route of routes) {
      if (route.method !== method) continue;
      const patternParts = route.pattern.split("/");
      if (patternParts.length !== parts.length) continue;
      const params = {};
      let ok = true;
      for (let i = 0; i < patternParts.length; i += 1) {
        const part = patternParts[i];
        if (part.startsWith(":")) params[part.slice(1)] = decodeURIComponent(parts[i]);
        else if (part !== parts[i]) { ok = false; break; }
      }
      if (ok) return { handler: route.handler, params };
    }
    return null;
  };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const matched = match(req.method, url.pathname);
    if (!matched) {
      res.statusCode = 404;
      res.end(JSON.stringify({ ok: false, error: { code: "NOT_FOUND" } }));
      return;
    }
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      const user = req.headers["x-user"] ? { email: String(req.headers["x-user"]), groups: [] } : null;
      if (user && req.headers["x-admin"] === "1") user.groups = ["admin"];
      const fakeReq = {
        user: authEnabled ? user : undefined,
        params: matched.params,
        query: Object.fromEntries(url.searchParams.entries()),
        body: raw ? JSON.parse(raw) : {},
      };
      const fakeRes = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(payload) {
          res.statusCode = this.statusCode;
          res.setHeader("content-type", "application/json; charset=utf-8");
          res.end(JSON.stringify(payload));
          return this;
        },
      };
      try {
        matched.handler(fakeReq, fakeRes);
      } catch (err) {
        res.statusCode = 500;
        res.end(JSON.stringify({ ok: false, error: { code: "INTERNAL", message: String(err?.message || err) } }));
      }
    });
  });
  return { server, store };
}

async function withServer(opts, fn) {
  const { server, store } = boot(opts);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, pathname, { as = null, admin = false, body = null } = {}) => {
    const headers = {};
    if (as) headers["x-user"] = as;
    if (admin) headers["x-admin"] = "1";
    if (body != null) headers["content-type"] = "application/json";
    const res = await fetch(base + pathname, {
      method,
      headers,
      body: body != null ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json() };
  };
  try {
    return await fn({ call, store, base });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

const OWNER = "owner@example.com";
const STRANGER = "stranger@example.com";

test("A1：未获邀请的账号进入 workspace → 403 + 指向邀请流程 + 不渲染工作台（真实 loopback HTTP）", async () => {
  await withServer({}, async ({ call }) => {
    const created = await call("POST", "/api/workspaces", {
      as: OWNER,
      body: { id: "ws-trial", title: "内部试用 workspace" },
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.workspace.ownerEmail, OWNER);
    assert.equal(created.body.ui.workbench, true);

    const denied = await call("GET", "/api/workspaces/ws-trial", { as: STRANGER });
    assert.equal(denied.status, 403);
    assert.equal(denied.body.ok, false);
    assert.equal(denied.body.schema, WORKSPACE_INVITE_SCHEMA);
    assert.equal(denied.body.code, INVITE_CODES.INVITE_REQUIRED);
    assert.equal(denied.body.error.code, INVITE_CODES.INVITE_REQUIRED);
    assert.match(denied.body.error.message, /内部试用需邀请/);
    assert.equal(denied.body.inviteFlow.requestPath, "/api/workspaces/invite-requests");
    assert.equal(denied.body.inviteFlow.method, "POST");
    assert.equal(denied.body.workspace, null, "拒绝体不得携带 workspace");
    assert.equal(denied.body.ui.render, "invite_gate");
    assert.equal(denied.body.ui.workbench, false, "未获邀请时不得渲染半截工作台");
    const text = JSON.stringify(denied.body);
    assert.equal(text.includes("内部试用 workspace"), false, "拒绝体泄露了 workspace title");
    assert.equal(text.includes(OWNER), false, "拒绝体泄露了 ownerEmail");

    // 指向邀请流程：未获邀请的账号能提交邀请申请（202 pending），管理员能看到
    const request = await call("POST", "/api/workspaces/invite-requests", {
      as: STRANGER,
      body: { workspaceId: "ws-trial", note: "想参加内部试用" },
    });
    assert.equal(request.status, 202);
    assert.equal(request.body.request.email, STRANGER);
    assert.equal(request.body.request.state, "pending");
    assert.equal(request.body.inviteFlow.requestPath, "/api/workspaces/invite-requests");

    const asAdmin = await call("GET", "/api/workspaces/invite-requests", { as: "steward@example.com", admin: true });
    assert.equal(asAdmin.status, 200);
    assert.equal(asAdmin.body.requests.length, 1);
    assert.equal(asAdmin.body.requests[0].email, STRANGER);
    // 普通账号看不到别人的申请
    const notAdmin = await call("GET", "/api/workspaces/invite-requests", { as: STRANGER });
    assert.equal(notAdmin.status, 403);

    // 列表面：被拒的 workspace 不出现
    const strangerList = await call("GET", "/api/workspaces", { as: STRANGER });
    assert.equal(strangerList.status, 200);
    assert.deepEqual(strangerList.body.workspaces, []);
    const ownerList = await call("GET", "/api/workspaces", { as: OWNER });
    assert.equal(ownerList.body.workspaces.length, 1);
    assert.equal(ownerList.body.workspaces[0].id, "ws-trial");
    assert.equal(ownerList.body.workspaces[0].role, "owner");
  });
});

test("邀请 → 被邀请账号可进入 → 接受成为成员；撤销后重新被挡（邀请流程闭环）", async () => {
  await withServer({}, async ({ call }) => {
    await call("POST", "/api/workspaces", { as: OWNER, body: { id: "ws-trial", title: "内部试用 workspace" } });

    // 非 owner 不能发邀请；未获邀请的账号也拿不到邀请列表
    const notOwner = await call("POST", "/api/workspaces/ws-trial/invites", { as: STRANGER, body: { email: "x@example.com" } });
    assert.equal(notOwner.status, 403);
    assert.equal(notOwner.body.code, INVITE_CODES.INVITE_REQUIRED);

    const invited = await call("POST", "/api/workspaces/ws-trial/invites", {
      as: OWNER,
      body: { email: "Invitee@Example.com", role: "viewer" },
    });
    assert.equal(invited.status, 201);
    assert.equal(invited.body.invite.email, "invitee@example.com");
    assert.equal(invited.body.invite.state, "pending");

    const invitesList = await call("GET", "/api/workspaces/ws-trial/invites", { as: OWNER });
    assert.equal(invitesList.status, 200);
    assert.equal(invitesList.body.invites.length, 1);

    // 被邀请的账号可进入 workspace
    const entry = await call("GET", "/api/workspaces/ws-trial", { as: "invitee@example.com" });
    assert.equal(entry.status, 200);
    assert.equal(entry.body.workspace.id, "ws-trial");
    assert.equal(entry.body.workspace.role, "viewer");
    assert.equal(entry.body.workspace.via, "invite");
    assert.equal(entry.body.ui.workbench, true);

    // 接受邀请 → 成为成员；之后角色来自 members
    const accepted = await call("POST", `/api/workspaces/ws-trial/invites/${invited.body.invite.id}/accept`, {
      as: "invitee@example.com",
    });
    assert.equal(accepted.status, 200);
    assert.equal(accepted.body.invite.state, "accepted");
    assert.equal(accepted.body.member.email, "invitee@example.com");
    const afterAccept = await call("GET", "/api/workspaces/ws-trial", { as: "invitee@example.com" });
    assert.equal(afterAccept.status, 200);
    assert.equal(afterAccept.body.workspace.via, "member");

    // 成员（非 owner）不能管理邀请
    const memberInvite = await call("POST", "/api/workspaces/ws-trial/invites", {
      as: "invitee@example.com",
      body: { email: "another@example.com" },
    });
    assert.equal(memberInvite.status, 403);
    assert.equal(memberInvite.body.workspace, null);

    // 撤销另一条邀请后，被撤销的邮箱再访问 → 403 INVITE_REVOKED + 邀请流程
    const second = await call("POST", "/api/workspaces/ws-trial/invites", {
      as: OWNER,
      body: { email: "late@example.com" },
    });
    assert.equal(second.status, 201);
    const revoked = await call("POST", `/api/workspaces/ws-trial/invites/${second.body.invite.id}/revoke`, { as: OWNER });
    assert.equal(revoked.status, 200);
    assert.equal(revoked.body.invite.state, "revoked");
    const lateEntry = await call("GET", "/api/workspaces/ws-trial", { as: "late@example.com" });
    assert.equal(lateEntry.status, 403);
    assert.equal(lateEntry.body.code, INVITE_CODES.INVITE_REVOKED);
    assert.equal(lateEntry.body.inviteFlow.requestPath, "/api/workspaces/invite-requests");
    assert.equal(lateEntry.body.workspace, null);
    assert.equal(lateEntry.body.ui.workbench, false);
  });
});

test("A2：已登录但无该 workspace 权限 → 403；未登录 → 401；都不泄露 workspace 内容", async () => {
  await withServer({}, async ({ call }) => {
    await call("POST", "/api/workspaces", { as: OWNER, body: { id: "ws-trial", title: "内部试用 workspace" } });
    await call("POST", "/api/workspaces/ws-trial/invites", { as: OWNER, body: { email: "mate@example.com", role: "operator" } });
    await call("POST", "/api/workspaces/ws-trial/invites", { as: OWNER, body: { email: "mate@example.com", role: "operator" } });
    const mateInvites = await call("GET", "/api/workspaces/ws-trial/invites", { as: OWNER });
    const mateInvite = mateInvites.body.invites.find((i) => i.email === "mate@example.com");
    await call("POST", `/api/workspaces/ws-trial/invites/${mateInvite.id}/accept`, { as: "mate@example.com" });

    // 未登录（空请求头）→ 401
    const anon = await call("GET", "/api/workspaces/ws-trial");
    assert.equal(anon.status, 401);
    assert.equal(anon.body.code, INVITE_CODES.AUTH_REQUIRED);
    assert.equal(anon.body.workspace, null);
    assert.equal(anon.body.ui.workbench, false);
    assert.equal(JSON.stringify(anon.body).includes("内部试用 workspace"), false);

    // 已登录但无该 workspace 权限（在别的 workspace 有权限 → provisioned）
    await call("POST", "/api/workspaces", { as: "other-owner@example.com", body: { id: "ws-other", title: "别人的 workspace" } });
    const forbidden = await call("GET", "/api/workspaces/ws-trial", { as: "other-owner@example.com" });
    assert.equal(forbidden.status, 403);
    assert.equal(forbidden.body.code, INVITE_CODES.FORBIDDEN);
    assert.equal(forbidden.body.inviteFlow, null);
    assert.equal(forbidden.body.workspace, null);
    assert.equal(forbidden.body.ui.render, "forbidden");
    assert.equal(forbidden.body.ui.workbench, false);
    const text = JSON.stringify(forbidden.body);
    assert.equal(text.includes("内部试用 workspace"), false, "403 不泄露 workspace title");
    assert.equal(text.includes(OWNER), false, "403 不泄露 ownerEmail");
    assert.equal(text.includes("mate@example.com"), false, "403 不泄露成员");

    // 直接访问 workspace 的子路径同样被挡（不泄露邀请/成员表）
    const invitesForbidden = await call("GET", "/api/workspaces/ws-trial/invites", { as: "other-owner@example.com" });
    assert.equal(invitesForbidden.status, 403);
    assert.equal(invitesForbidden.body.workspace, null);
    assert.equal(JSON.stringify(invitesForbidden.body).includes("mate@example.com"), false);

    // owner 本人可进入，且成员与角色可见
    const ownerEntry = await call("GET", "/api/workspaces/ws-trial", { as: OWNER });
    assert.equal(ownerEntry.status, 200);
    assert.equal(ownerEntry.body.workspace.role, "owner");
    assert.equal(ownerEntry.body.workspace.members[0].email, "mate@example.com");
    assert.equal(ownerEntry.body.workspace.members[0].role, "operator");

    // 宿主管理员（steward）按宿主既有姿势可进入
    const adminEntry = await call("GET", "/api/workspaces/ws-trial", { as: "steward@example.com", admin: true });
    assert.equal(adminEntry.status, 200);
    assert.equal(adminEntry.body.workspace.role, "admin");
  });
});

test("未启认证的本地部署：不设第二道名单；workspace 不存在给 404", async () => {
  await withServer({ authEnabled: false }, async ({ call }) => {
    const created = await call("POST", "/api/workspaces", { body: { id: "ws-local", title: "本地 workspace" } });
    assert.equal(created.status, 201);
    assert.equal(created.body.workspace.ownerEmail, "owner@local");
    const entry = await call("GET", "/api/workspaces/ws-local");
    assert.equal(entry.status, 200);
    assert.equal(entry.body.workspace.via, "local");
    const missing = await call("GET", "/api/workspaces/no-such-ws");
    assert.equal(missing.status, 404);
    assert.equal(missing.body.error.code, "WORKSPACE_NOT_FOUND");
  });
});

test("非法输入：坏邮箱 400、重复 workspace 409、接受别人的邀请 403", async () => {
  await withServer({}, async ({ call }) => {
    await call("POST", "/api/workspaces", { as: OWNER, body: { id: "ws-trial", title: "内部试用 workspace" } });
    const dup = await call("POST", "/api/workspaces", { as: OWNER, body: { id: "ws-trial" } });
    assert.equal(dup.status, 409);
    assert.equal(dup.body.error.code, "WORKSPACE_EXISTS");

    const badEmail = await call("POST", "/api/workspaces/ws-trial/invites", { as: OWNER, body: { email: "not-an-email" } });
    assert.equal(badEmail.status, 400);
    assert.equal(badEmail.body.error.code, "INVITE_EMAIL_INVALID");

    const invite = await call("POST", "/api/workspaces/ws-trial/invites", { as: OWNER, body: { email: "invitee@example.com" } });
    const wrongAccount = await call("POST", `/api/workspaces/ws-trial/invites/${invite.body.invite.id}/accept`, {
      as: "someone-else@example.com",
    });
    assert.equal(wrongAccount.status, 403);
    assert.equal(wrongAccount.body.error.code, "INVITE_FORBIDDEN");
  });
});