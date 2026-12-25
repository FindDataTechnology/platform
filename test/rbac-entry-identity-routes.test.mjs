// ── 入口签票路由 + 严格模式 posture/拒绝语义（真实 Facet 路由注册）──
import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { registerRbacRoutes } from "../facet/rbac-routes.js";
import { signIdentity, verifyIdentityToken } from "../lib/rbac-identity.js";

const SECRET = "entry-route-identity-secret-0123456789abcdef";
const ISSUER_TOKEN = "entry-route-issuer-token-0123456789abcdef";

async function withEnv(vars, fn) {
  const saved = {};
  for (const k of Object.keys(vars)) {
    saved[k] = process.env[k];
    if (vars[k] === undefined || vars[k] === null) delete process.env[k];
    else process.env[k] = String(vars[k]);
  }
  try {
    return await fn();
  } finally {
    for (const k of Object.keys(vars)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

function makeApp({ policies = [], user = null } = {}) {
  const decisions = [];
  const store = {
    async livePolicies() {
      return policies;
    },
    async recordDecision(rec) {
      decisions.push(rec);
    },
    async getDefaultEffect() {
      return "allow";
    },
    async getSettings() {
      return {};
    },
    fallbackDefaultEffect: "allow",
  };
  const app = express();
  app.use(express.json());
  registerRbacRoutes(app, { resolveUser: () => user, store });
  app.use((err, _req, res, _next) => res.status(500).json({ error: err.message }));
  return { app, decisions };
}

async function withServer(app, fn) {
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  try {
    return await fn(async (method, p, { token, headers = {}, body } = {}) => {
      const h = { ...headers };
      if (token) h["x-rbac-identity"] = token;
      if (body !== undefined) h["content-type"] = "application/json";
      const res = await fetch(`http://127.0.0.1:${server.address().port}${p}`, {
        method,
        headers: h,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      return { status: res.status, body: await res.json().catch(() => ({})) };
    });
  } finally {
    server.close();
  }
}

const ENV_ON = {
  RBAC_IDENTITY_SECRET: SECRET,
  RBAC_IDENTITY_AUDIENCE: "facet",
  RBAC_ENTRY_ISSUER_TOKEN: ISSUER_TOKEN,
  RBAC_IDENTITY_REQUIRE: "0",
};

test("sign: owner 人类会话可签发短票，落 rbac_decisions 审计且响应不泄露密钥", async () => {
  await withEnv(ENV_ON, async () => {
    const { app, decisions } = makeApp({ user: { email: "owner@local" } });
    await withServer(app, async (call) => {
      const res = await call("POST", "/api/rbac/identity/sign", {
        body: { principal: { kind: "agent", id: "entry-agent", roleId: "viewer" }, ttlSec: 60 },
      });
      assert.equal(res.status, 200);
      assert.match(res.body.token, /^rbac1\./);
      assert.equal(res.body.issuedBy, "human");
      assert.equal(res.body.principal.id, "entry-agent");
      assert.equal(JSON.stringify(res.body).includes(SECRET), false);
      const verified = verifyIdentityToken(res.body.token, {
        secret: SECRET,
        expectedAudience: "facet",
        maxTtlSec: 3600,
      });
      assert.equal(verified.ok, true);
      assert.deepEqual(verified.principal, { kind: "agent", id: "entry-agent", roleId: "viewer" });
      assert.equal(decisions.length, 1);
      assert.equal(decisions[0].principalId, "entry-agent");
      assert.equal(decisions[0].action, "call");
      assert.equal(decisions[0].resource, "identity:rbac");
      assert.equal(decisions[0].channel, "rbac-entry-issuer");
    });
  });
});

test("sign: 独立入口 bearer 可在无人类会话时签发；错误/缺失 bearer 不签发", async () => {
  await withEnv(ENV_ON, async () => {
    const { app, decisions } = makeApp({ user: null });
    await withServer(app, async (call) => {
      const ok = await call("POST", "/api/rbac/identity/sign", {
        headers: { "x-rbac-issuer-token": ISSUER_TOKEN },
        body: { principal: { kind: "service", id: "gateway-1" }, ttlSec: 30 },
      });
      assert.equal(ok.status, 200);
      assert.equal(ok.body.issuedBy, "issuer-token");
      assert.equal(ok.body.principal.id, "gateway-1");
      assert.equal(decisions.length, 1);

      const wrong = await call("POST", "/api/rbac/identity/sign", {
        headers: { "x-rbac-issuer-token": "wrong-wrong-wrong-wrong" },
        body: { principal: { kind: "agent", id: "entry-agent" } },
      });
      assert.equal(wrong.status, 401);

      const missing = await call("POST", "/api/rbac/identity/sign", {
        body: { principal: { kind: "agent", id: "entry-agent" } },
      });
      assert.equal(missing.status, 401);
      assert.equal(decisions.length, 1, "失败调用不得产生签发审计");
    });
  });
});

test("sign: 普通 agent 凭证不能自签/代签（无独立入口 bearer 时 403）", async () => {
  await withEnv(ENV_ON, async () => {
    const { app } = makeApp({ user: null });
    await withServer(app, async (call) => {
      const agentToken = signIdentity({ kind: "agent", id: "entry-agent" }, { secret: SECRET, audience: "facet" });
      const res = await call("POST", "/api/rbac/identity/sign", {
        token: agentToken,
        body: { principal: { kind: "agent", id: "other-agent" } },
      });
      assert.equal(res.status, 403);
      assert.equal(res.body.code, "RBAC_ISSUER_REQUIRED");
    });
  });
});

test("sign: 超长 TTL / 非 agent-service 主体 400；未配置密钥 503", async () => {
  await withEnv(ENV_ON, async () => {
    const { app, decisions } = makeApp({ user: { email: "owner@local" } });
    await withServer(app, async (call) => {
      const long = await call("POST", "/api/rbac/identity/sign", {
        body: { principal: { kind: "agent", id: "a1" }, ttlSec: 86401 },
      });
      assert.equal(long.status, 400);
      assert.equal(long.body.code, "TTL_EXCEEDS_MAX");
      const user = await call("POST", "/api/rbac/identity/sign", {
        body: { principal: { kind: "user", id: "owner@local" } },
      });
      assert.equal(user.status, 400);
      assert.equal(user.body.code, "UNSUPPORTED_PRINCIPAL_KIND");
      const missing = await call("POST", "/api/rbac/identity/sign", { body: {} });
      assert.equal(missing.status, 400);
      assert.equal(missing.body.code, "PRINCIPAL_REQUIRED");
      assert.equal(decisions.length, 0);
    });
  });
  await withEnv(
    { RBAC_IDENTITY_SECRET: undefined, RBAC_ENTRY_ISSUER_TOKEN: undefined, RBAC_IDENTITY_REQUIRE: "0" },
    async () => {
      const { app } = makeApp({ user: { email: "owner@local" } });
      await withServer(app, async (call) => {
        const res = await call("POST", "/api/rbac/identity/sign", {
          body: { principal: { kind: "agent", id: "a1" } },
        });
        assert.equal(res.status, 503);
        assert.equal(res.body.code, "RBAC_IDENTITY_NOT_CONFIGURED");
      });
    },
  );
});

test("strict posture: settings 暴露 identity 状态且不泄密钥", async () => {
  await withEnv({ ...ENV_ON, RBAC_IDENTITY_REQUIRE: "1" }, async () => {
    const { app } = makeApp({ user: { email: "owner@local" } });
    await withServer(app, async (call) => {
      const res = await call("GET", "/api/rbac/settings");
      assert.equal(res.status, 200);
      assert.equal(res.body.identity.configured, true);
      assert.equal(res.body.identity.require, true);
      assert.equal(res.body.identity.expectedAudience, "facet");
      assert.equal(res.body.identity.entryIssuerConfigured, true);
      assert.equal(JSON.stringify(res.body).includes(SECRET), false);
      assert.equal(JSON.stringify(res.body).includes(ISSUER_TOKEN), false);
    });
  });
  await withEnv(
    { RBAC_IDENTITY_SECRET: undefined, RBAC_IDENTITY_AUDIENCE: undefined, RBAC_IDENTITY_REQUIRE: undefined, RBAC_ENTRY_ISSUER_TOKEN: undefined },
    async () => {
      const { app } = makeApp({ user: { email: "owner@local" } });
      await withServer(app, async (call) => {
        const res = await call("GET", "/api/rbac/settings");
        assert.equal(res.status, 200);
        assert.equal(res.body.identity.configured, false);
        assert.equal(res.body.identity.require, false);
        assert.equal(res.body.identity.expectedAudience, null);
      });
    },
  );
});

test("strict mode: 裸身份头/伪造凭证 401，合法短票 allow，人类会话不受影响", async () => {
  await withEnv({ ...ENV_ON, RBAC_IDENTITY_REQUIRE: "1" }, async () => {
    const policies = [
      {
        id: "entry-read",
        principal: { kind: "agent", id: "entry-agent" },
        resource: "api:entry-check/read",
        actions: ["read"],
        effect: "allow",
        mode: "enforce",
      },
    ];
    const { app } = makeApp({ policies, user: null });
    await withServer(app, async (call) => {
      const bare = await call("POST", "/api/rbac/authorize", {
        headers: { "x-facet-agent-id": "entry-agent" },
        body: { action: "read", resource: "api:entry-check/read" },
      });
      assert.equal(bare.status, 401);
      assert.equal(bare.body.code, "RBAC_IDENTITY_INVALID");
      assert.equal(bare.body.reasonCode, "RBAC_IDENTITY_REQUIRED");

      const wrongSecret = `${SECRET}-wrong`;
      const forged = signIdentity({ kind: "agent", id: "entry-agent" }, { secret: wrongSecret, audience: "facet" });
      const bad = await call("POST", "/api/rbac/authorize", {
        token: forged,
        body: { action: "read", resource: "api:entry-check/read" },
      });
      assert.equal(bad.status, 401);
      assert.equal(bad.body.code, "RBAC_IDENTITY_INVALID");
      assert.equal(bad.body.reasonCode, "BAD_SIGNATURE");

      const goodToken = signIdentity({ kind: "agent", id: "entry-agent" }, { secret: SECRET, audience: "facet" });
      const allowed = await call("POST", "/api/rbac/authorize", {
        token: goodToken,
        body: { action: "read", resource: "api:entry-check/read" },
      });
      assert.equal(allowed.status, 200);
      assert.equal(allowed.body.decision, true);
      assert.equal(allowed.body.principal.id, "entry-agent");

      // GET /api/rbac/settings 等只读面也必须接受合法非人类凭证；
      // 回归：requireUser 返回 falsy 会让 handler 静默 return、请求挂死。
      const settingsWithToken = await call("GET", "/api/rbac/settings", { token: goodToken });
      assert.equal(settingsWithToken.status, 200);
      assert.equal(settingsWithToken.body.identity.require, true);
    });

    const humanApp = makeApp({ policies, user: { email: "owner@local" } });
    await withServer(humanApp.app, async (call) => {
      const settings = await call("GET", "/api/rbac/settings");
      assert.equal(settings.status, 200, "严格模式不能误伤 owner 登录会话");
      const check = await call("POST", "/api/rbac/check", {
        body: { action: "read", resource: "api:entry-check/read" },
      });
      assert.equal(check.status, 200);
      assert.equal(check.body.result.decision, true);
    });
  });
});