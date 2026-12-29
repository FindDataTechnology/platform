// 规则层 P2：RBAC 可信身份凭证（短期签名主体）与执行面接入。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import test from "node:test";
import {
  signIdentity,
  verifyIdentityToken,
  verifyIdentityHeaders,
  tokenFromHeaders,
  RBAC_IDENTITY_LIMITS,
} from "../lib/rbac-identity.js";
import { principalFromFleetHeaders, resolvePlatformMcpPrincipal } from "../lib/rbac-mcp-adapter.js";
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

test("identity CLI: sign|verify|show 可签发并验证短期凭证", () => {
  const script = join(import.meta.dirname, "..", "scripts", "rbac-identity.mjs");
  const baseEnv = { ...process.env, RBAC_IDENTITY_SECRET: SECRET, RBAC_IDENTITY_AUDIENCE: "facet" };
  const sign = spawnSync(
    process.execPath,
    [script, "sign", "--kind", "service", "--id", "ops-runner", "--audience", "facet", "--ttl", "120", "--json"],
    { encoding: "utf8", env: baseEnv },
  );
  assert.equal(sign.status, 0, sign.stderr);
  const signed = JSON.parse(sign.stdout);
  assert.match(signed.token, /^rbac1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  assert.deepEqual(signed.principal, { kind: "service", id: "ops-runner" });

  const verify = spawnSync(process.execPath, [script, "verify", signed.token], { encoding: "utf8", env: baseEnv });
  assert.equal(verify.status, 0, verify.stderr);
  const verified = JSON.parse(verify.stdout);
  assert.equal(verified.ok, true);
  assert.deepEqual(verified.principal, { kind: "service", id: "ops-runner" });

  const wrongAudience = spawnSync(process.execPath, [script, "verify", signed.token], {
    encoding: "utf8",
    env: { ...baseEnv, RBAC_IDENTITY_AUDIENCE: "other" },
  });
  assert.equal(wrongAudience.status, 1);
  assert.equal(JSON.parse(wrongAudience.stdout).code, "BAD_AUDIENCE");

  const [p, body, sig] = signed.token.split(".");
  const tampered = `${p}.${body}.${sig.slice(0, -1)}${sig.endsWith("A") ? "B" : "A"}`;
  const bad = spawnSync(process.execPath, [script, "verify", tampered], { encoding: "utf8", env: baseEnv });
  assert.equal(bad.status, 1);
  assert.equal(JSON.parse(bad.stdout).code, "BAD_SIGNATURE");

  const show = spawnSync(process.execPath, [script, "show"], {
    encoding: "utf8",
    env: { ...baseEnv, RBAC_IDENTITY_REQUIRE: "1" },
  });
  assert.equal(show.status, 0);
  const shown = JSON.parse(show.stdout);
  assert.equal(shown.configured, true);
  assert.equal(shown.require, true);
  assert.equal(shown.expectedAudience, "facet");
  assert.ok(!show.stdout.includes(SECRET), "show 不能打印密钥");
});

test("middleware: 过期/篡改/受众不符/缺密钥凭证 401 带 reasonCode 且绝不回退裸身份头", async () => {
  const now = Date.now();
  const valid = signIdentity({ kind: "agent", id: "signed-bot" }, { secret: SECRET, ttlSec: 600, now });
  const [p, body, sig] = valid.split(".");
  const tampered = `${p}.${body}.${sig.slice(0, -1)}${sig.endsWith("A") ? "B" : "A"}`;
  const expired = signIdentity({ kind: "agent", id: "signed-bot" }, { secret: SECRET, ttlSec: 60, now: now - 3_600_000 });
  const audToken = signIdentity({ kind: "agent", id: "signed-bot" }, { secret: SECRET, ttlSec: 600, now, audience: "facet" });
  const cases = [
    { name: "过期", token: expired, env: { RBAC_IDENTITY_SECRET: SECRET, RBAC_IDENTITY_AUDIENCE: null }, reason: "EXPIRED" },
    { name: "篡改", token: tampered, env: { RBAC_IDENTITY_SECRET: SECRET, RBAC_IDENTITY_AUDIENCE: null }, reason: "BAD_SIGNATURE" },
    { name: "受众不符", token: audToken, env: { RBAC_IDENTITY_SECRET: SECRET, RBAC_IDENTITY_AUDIENCE: "other" }, reason: "BAD_AUDIENCE" },
    { name: "缺密钥", token: valid, env: { RBAC_IDENTITY_SECRET: null, RBAC_IDENTITY_AUDIENCE: null }, reason: "SECRET_INVALID" },
  ];
  for (const c of cases) {
    await withEnv({ RBAC_IDENTITY_REQUIRE: null, ...c.env }, async () => {
      const store = fakeStore({ defaultEffect: "allow" });
      const mw = rbacMiddleware({ resolveUser, store, channel: "facet-api" });
      const res = fakeRes();
      let next = false;
      await mw(
        fakeReq({
          headers: { "x-rbac-identity": c.token, authorization: `Bearer ${c.token}`, "x-facet-agent-id": "signed-bot" },
        }),
        res,
        () => {
          next = true;
        },
      );
      assert.equal(next, false, `${c.name} 凭证不得放行`);
      assert.equal(res.code, 401, `${c.name} 凭证必须 401`);
      assert.equal(res.body.code, "RBAC_IDENTITY_INVALID", `${c.name} 凭证 code`);
      assert.equal(res.body.reasonCode, c.reason, `${c.name} 凭证 reasonCode`);
      assert.equal(store.decisions.length, 0, `${c.name} 凭证不得进入裁决，更不能按裸 x-facet-agent-id 放行`);
    });
  }
});

test("middleware: 默认开关兼容旧客户端裸身份头，合法签名凭证优先于裸身份头", async () => {
  await withEnv({ RBAC_IDENTITY_SECRET: SECRET, RBAC_IDENTITY_REQUIRE: null }, async () => {
    const store = fakeStore({ defaultEffect: "allow" });
    const mw = rbacMiddleware({ resolveUser, store, channel: "facet-api" });
    const legacy = fakeRes();
    let next = false;
    await mw(fakeReq({ headers: { "x-facet-agent-id": "legacy-bot", "x-facet-team-id": "team-legacy" } }), legacy, () => {
      next = true;
    });
    assert.equal(next, true);
    assert.equal(store.decisions[0].principalId, "legacy-bot");

    const token = signIdentity({ kind: "agent", id: "signed-bot", teamId: "team-signed" }, { secret: SECRET, now: Date.now() });
    const signedRes = fakeRes();
    let signedNext = false;
    await mw(
      fakeReq({ headers: { "x-rbac-identity": token, "x-facet-agent-id": "legacy-bot", "x-facet-team-id": "team-legacy" } }),
      signedRes,
      () => {
        signedNext = true;
      },
    );
    assert.equal(signedNext, true);
    assert.equal(store.decisions[1].principalId, "signed-bot");
    assert.equal(store.decisions[1].teamId, "team-signed");
  });
});

test("platform MCP injection: 与 Facet HTTP / MCP adapter 共用验签，有效凭证优先、无效凭证不降级", async () => {
  const humanId = "owner@local";
  await withEnv({ RBAC_IDENTITY_SECRET: SECRET, RBAC_IDENTITY_REQUIRE: null, RBAC_IDENTITY_AUDIENCE: "facet" }, () => {
    const now = Date.now();
    const token = signIdentity({ kind: "agent", id: "m_signed", teamId: "f_signed" }, { secret: SECRET, now, audience: "facet" });
    const fleet = { "x-fleet-fleet-id": "f_other", "x-fleet-member-id": "m_other" };
    // 有效凭证（x-rbac-identity / Bearer）优先，不回落 fleet 头或人类账号
    assert.deepEqual(resolvePlatformMcpPrincipal({ "x-rbac-identity": token, ...fleet }, { humanId }), {
      kind: "agent",
      id: "m_signed",
      teamId: "f_signed",
    });
    assert.deepEqual(resolvePlatformMcpPrincipal({ authorization: `Bearer ${token}`, ...fleet }, { humanId }), {
      kind: "agent",
      id: "m_signed",
      teamId: "f_signed",
    });
    // 无效 / 过期 / 受众不符凭证 → null，不降级为 fleet 头或人类账号
    assert.equal(resolvePlatformMcpPrincipal({ "x-rbac-identity": "rbac1.bad.sig", ...fleet }, { humanId }), null);
    const expired = signIdentity({ kind: "agent", id: "m_exp" }, { secret: SECRET, ttlSec: 60, now: now - 3_600_000 });
    assert.equal(resolvePlatformMcpPrincipal({ "x-rbac-identity": expired }, { humanId }), null);
    const otherAud = signIdentity({ kind: "agent", id: "m_aud" }, { secret: SECRET, now, audience: "other" });
    assert.equal(resolvePlatformMcpPrincipal({ "x-rbac-identity": otherAud }, { humanId }), null);
    // 未带凭证：默认档兼容旧客户端（fleet 头 → 人类账号）
    assert.deepEqual(resolvePlatformMcpPrincipal(fleet, { humanId }), { kind: "agent", id: "m_other", teamId: "f_other" });
    assert.deepEqual(resolvePlatformMcpPrincipal({}, { humanId: "Owner@Local " }), { kind: "user", id: "owner@local" });
  });
  await withEnv({ RBAC_IDENTITY_SECRET: SECRET, RBAC_IDENTITY_REQUIRE: "1", RBAC_IDENTITY_AUDIENCE: null }, () => {
    const token = signIdentity({ kind: "agent", id: "m_signed" }, { secret: SECRET, now: Date.now() });
    assert.deepEqual(resolvePlatformMcpPrincipal({ "x-rbac-identity": token }, { humanId }), { kind: "agent", id: "m_signed" });
    // 严格模式：裸 fleet 头与无凭证的人类兜底一律收口
    assert.equal(resolvePlatformMcpPrincipal({ "x-fleet-fleet-id": "f_1", "x-fleet-member-id": "m_1" }, { humanId }), null);
    assert.equal(resolvePlatformMcpPrincipal({}, { humanId }), null);
  });
  await withEnv({ RBAC_IDENTITY_SECRET: null, RBAC_IDENTITY_REQUIRE: null, RBAC_IDENTITY_AUDIENCE: null }, () => {
    const token = signIdentity({ kind: "agent", id: "m_signed" }, { secret: SECRET, now: Date.now() });
    assert.equal(resolvePlatformMcpPrincipal({ "x-rbac-identity": token }, { humanId }), null, "缺密钥时必须 fail-closed");
  });
});
