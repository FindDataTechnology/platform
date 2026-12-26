// 规则层 P2：RBAC 可信身份凭证（短期签名主体）与执行面接入。
import assert from "node:assert/strict";
import test from "node:test";
import {
  signIdentity,
  verifyIdentityToken,
  verifyIdentityHeaders,
  tokenFromHeaders,
  RBAC_IDENTITY_LIMITS,
} from "../lib/rbac-identity.js";
import { principalFromFleetHeaders } from "../lib/rbac-mcp-adapter.js";
import { rbacMiddleware } from "../facet/rbac-routes.js";

const SECRET = "rbac-identity-test-secret-0123456789";
const NOW = 1_800_000_000_000;

async function withEnv(patch, fn) {
  const saved = {};
  for (const [k, v] of Object.entries(patch)) {
    saved[k] = process.env[k];
    if (v == null) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v == null) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

function fakeRes() {
  return {
    code: 200,
    headers: {},
    body: null,
    status(c) {
      this.code = c;
      return this;
    },
    json(b) {
      this.body = b;
      return this;
    },
    set(k, v) {
      this.headers[k] = v;
      return this;
    },
  };
}

function fakeReq({ method = "POST", path = "/api/packs", headers = {}, user = null } = {}) {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    method,
    path,
    headers: lower,
    get: (h) => lower[String(h).toLowerCase()] ?? undefined,
    user,
  };
}

function fakeStore({ policies = [], defaultEffect = "deny" } = {}) {
  const store = {
    fallbackDefaultEffect: defaultEffect,
    decisions: [],
    livePolicies: async () => policies,
    getDefaultEffect: async () => defaultEffect,
    recordDecision: async (r) => {
      store.decisions.push(r);
    },
  };
  return store;
}

const resolveUser = (req) => req.user;

test("identity: 签发的短期凭证可验签并还原主体坐标", () => {
  const principal = { kind: "agent", id: "legal-bot", teamId: "team-1", roleId: "role-a", ownerId: "owner@local" };
  const token = signIdentity(principal, { secret: SECRET, ttlSec: 600, now: NOW, issuer: "platform", audience: "facet" });
  assert.match(token, /^rbac1\.[A-Za-z0-9_.-]+\.[A-Za-z0-9_.-]+$/);
  const out = verifyIdentityToken(token, { secret: SECRET, now: NOW + 5000, expectedAudience: "facet" });
  assert.equal(out.ok, true);
  assert.deepEqual(out.principal, principal);
  assert.equal(out.payload.iss, "platform");
  assert.equal(out.payload.aud, "facet");
  assert.equal(out.payload.exp - out.payload.iat, 600);
});

test("identity: 过期 / 篡改 / 受众不符 / 超长有效期 / 缺密钥一律拒绝", () => {
  const token = signIdentity({ kind: "agent", id: "a1" }, { secret: SECRET, ttlSec: 60, now: NOW, audience: "facet" });
  assert.equal(verifyIdentityToken(token, { secret: SECRET, now: NOW + 61_000 }).code, "EXPIRED");
  const [p, body, sig] = token.split(".");
  const tamperedSig = sig.slice(0, -1) + (sig.endsWith("A") ? "B" : "A");
  assert.equal(verifyIdentityToken(`${p}.${body}.${tamperedSig}`, { secret: SECRET, now: NOW }).code, "BAD_SIGNATURE");
  const forgedPayload = Buffer.from(JSON.stringify({ v: 1, kind: "agent", id: "root", iat: NOW / 1000, exp: NOW / 1000 + 60 }))
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
  assert.equal(verifyIdentityToken(`${p}.${forgedPayload}.${sig}`, { secret: SECRET, now: NOW }).ok, false);
  assert.equal(verifyIdentityToken(token, { secret: SECRET, now: NOW, expectedAudience: "other" }).code, "BAD_AUDIENCE");
  assert.equal(verifyIdentityToken(token, { secret: "short", now: NOW }).code, "SECRET_INVALID");
  assert.equal(verifyIdentityToken("not-a-token", { secret: SECRET, now: NOW }).code, "MALFORMED");
  const longToken = signIdentity({ kind: "agent", id: "a1" }, { secret: SECRET, ttlSec: 3600, now: NOW });
  assert.equal(verifyIdentityToken(longToken, { secret: SECRET, now: NOW, maxTtlSec: 60 }).code, "BAD_CLAIMS");
  assert.throws(() => signIdentity({ kind: "agent", id: "a1" }, { secret: SECRET, ttlSec: RBAC_IDENTITY_LIMITS.MAX_TTL_SEC + 1 }), /ttlSec/);
  assert.throws(() => signIdentity({ kind: "unknown", id: "a1" }, { secret: SECRET }), /kind/);
});

test("identity: 请求头提取支持 x-rbac-identity 与 Authorization Bearer", () => {
  const token = signIdentity({ kind: "service", id: "ops-runner" }, { secret: SECRET, now: NOW });
  assert.equal(tokenFromHeaders({ "x-rbac-identity": token }), token);
  assert.equal(tokenFromHeaders({ Authorization: `Bearer ${token}` }), token);
  assert.equal(tokenFromHeaders({ Authorization: "Bearer some-other-jwt" }), "");
  assert.equal(tokenFromHeaders({}), "");
  const fromAuth = verifyIdentityHeaders({ authorization: `Bearer ${token}` }, { secret: SECRET, now: NOW });
  assert.equal(fromAuth.ok, true);
  assert.equal(fromAuth.principal.kind, "service");
  assert.equal(fromAuth.source, "token");
  assert.equal(verifyIdentityHeaders({}, { require: true }).code, "RBAC_IDENTITY_REQUIRED");
  assert.equal(verifyIdentityHeaders({ "x-rbac-identity": "rbac1.bad.sig" }, { secret: SECRET }).code, "BAD_SIGNATURE");
});

test("identity: MCP adapter 优先验签，凭证非法不回退裸 fleet 头；严格模式拒绝裸头", async () => {
  const token = signIdentity({ kind: "agent", id: "m_1", teamId: "f_1", persona: "impl" }, { secret: SECRET, now: Date.now() });
  await withEnv({ RBAC_IDENTITY_SECRET: SECRET, RBAC_IDENTITY_REQUIRE: null }, () => {
    const viaToken = principalFromFleetHeaders({
      "x-rbac-identity": token,
      "x-fleet-fleet-id": "f_other",
      "x-fleet-member-id": "m_other",
    });
    assert.deepEqual(viaToken, { kind: "agent", id: "m_1", teamId: "f_1", persona: "impl" });
    const bad = principalFromFleetHeaders({ "x-rbac-identity": "rbac1.x.y", "x-fleet-fleet-id": "f_1", "x-fleet-member-id": "m_1" });
    assert.equal(bad, null);
    const legacy = principalFromFleetHeaders({ "x-fleet-fleet-id": "f_1", "x-fleet-member-id": "m_1" });
    assert.equal(legacy.id, "m_1");
  });
  await withEnv({ RBAC_IDENTITY_SECRET: SECRET, RBAC_IDENTITY_REQUIRE: "1" }, () => {
    assert.equal(principalFromFleetHeaders({ "x-fleet-fleet-id": "f_1", "x-fleet-member-id": "m_1" }), null);
    assert.equal(principalFromFleetHeaders({ "x-rbac-identity": token }).id, "m_1");
  });
});

test("middleware: 合法凭证按凭证主体裁决；非法/缺失凭证 401 fail-closed", async () => {
  const token = signIdentity({ kind: "agent", id: "signed-bot", teamId: "t1" }, { secret: SECRET, now: Date.now() });
  const invalid = "rbac1.bad.signature";
  await withEnv({ RBAC_IDENTITY_SECRET: SECRET, RBAC_IDENTITY_REQUIRE: null }, async () => {
    const store = fakeStore({
      defaultEffect: "deny",
      policies: [
        {
          id: "allow-signed",
          principal: { kind: "agent", id: "signed-bot" },
          resource: "api:packs/publish",
          actions: ["create"],
          effect: "allow",
          mode: "enforce",
        },
      ],
    });
    const mw = rbacMiddleware({ resolveUser, store, channel: "facet-api" });
    const res = fakeRes();
    let next = false;
    await mw(fakeReq({ headers: { "x-rbac-identity": token } }), res, () => {
      next = true;
    });
    assert.equal(next, true);
    assert.equal(res.headers["x-rbac-verdict"], "allow");
    assert.equal(store.decisions[0].principalId, "signed-bot");

    const res2 = fakeRes();
    let next2 = false;
    await mw(fakeReq({ headers: { "x-rbac-identity": invalid, "x-facet-agent-id": "signed-bot" } }), res2, () => {
      next2 = true;
    });
    assert.equal(next2, false);
    assert.equal(res2.code, 401);
    assert.equal(res2.body.code, "RBAC_IDENTITY_INVALID");
  });
  await withEnv({ RBAC_IDENTITY_SECRET: SECRET, RBAC_IDENTITY_REQUIRE: "1" }, async () => {
    const mw = rbacMiddleware({ resolveUser, store: fakeStore(), channel: "facet-api" });
    const res = fakeRes();
    let next = false;
    await mw(fakeReq({ headers: { "x-facet-agent-id": "plain-bot" } }), res, () => {
      next = true;
    });
    assert.equal(next, false);
    assert.equal(res.code, 401);
    assert.equal(res.body.code, "RBAC_IDENTITY_INVALID");
    assert.equal(res.body.reasonCode, "RBAC_IDENTITY_REQUIRED");
  });
});
test("strict identity mode: device-pairing doors reach their own auth instead of 401 RBAC gate", async () => {
  await withEnv({ RBAC_IDENTITY_SECRET: SECRET, RBAC_IDENTITY_REQUIRE: "1" }, async () => {
    const mw = rbacMiddleware({ resolveUser, store: fakeStore(), channel: "facet-api" });
    for (const path of ["/api/app/challenge", "/api/app/login", "/api/app/pair"]) {
      const res = fakeRes();
      let next = false;
      await mw(fakeReq({ method: "POST", path, headers: {} }), res, () => {
        next = true;
      });
      assert.equal(next, true, `${path} must bypass the RBAC gate`);
      assert.equal(res.code, 200);
    }
    // Non-public write routes still fail closed without a credential.
    const res = fakeRes();
    let next = false;
    await mw(fakeReq({ method: "POST", path: "/api/packs", headers: {} }), res, () => {
      next = true;
    });
    assert.equal(next, false);
    assert.equal(res.code, 401);
    assert.equal(res.body.reasonCode, "RBAC_IDENTITY_REQUIRED");
  });
});
