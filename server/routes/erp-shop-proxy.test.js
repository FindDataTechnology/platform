// 店面子代理（/shop/*）：身份模型与 ERP 后台不同，这组测试守那条差别。
//
// 三条判据：
//   1. **匿名可读**——没有会话也放行（店面访客没有账号）；
//   2. **委托头只认验签**——伪造的 x-erp-grant-* 必须被剥掉；
//   3. **无 grant 时不注入**——行为与改造前相同。

import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";

import { CLIENT_IDENTITY_HEADERS_FOR_TEST, resolveIdentityHeaders } from "./erp-proxy.js";
import { _resetGrantKeyCache, verifyGrant } from "../grant-verify.js";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1", alg: "EdDSA", use: "sig" };
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const future = () => Math.floor(Date.now() / 1000) + 600;
const fetchOk = async () => ({ ok: true, json: async () => ({ keys: [jwk] }) });

function grant(over = {}) {
  const h = b64({ alg: "EdDSA", kid: "k1", typ: "JWT" });
  const p = b64({ sub: "agent:x", aud: "erp-vertical-api", jti: "j1", budget: { amount: "200" }, exp: future(), ...over });
  const input = `${h}.${p}`;
  return `${input}.${sign(null, Buffer.from(input, "utf8"), privateKey).toString("base64url")}`;
}

test("委托头在客户端可伪造清单里（会被剥掉）", () => {
  assert.ok(CLIENT_IDENTITY_HEADERS_FOR_TEST.includes("x-erp-grant-jti"));
  assert.ok(CLIENT_IDENTITY_HEADERS_FOR_TEST.includes("x-erp-grant-budget"));
});

test("有已验签的 grant 才注入委托头", () => {
  const h = resolveIdentityHeaders(
    { email: "a@example.com" },
    { deploymentTenantId: "acme", bindings: {}, grant: { jti: "j1", budget: { amount: "200" } } },
  );
  assert.equal(h["x-erp-grant-jti"], "j1");
  assert.equal(h["x-erp-grant-budget"], "200");
});

test("无 grant 时不注入（与改造前逐字节相同）", () => {
  const h = resolveIdentityHeaders({ email: "a@example.com" }, { deploymentTenantId: "acme", bindings: {} });
  assert.equal(h["x-erp-grant-jti"], undefined);
  assert.equal(h["x-erp-grant-budget"], undefined);
});

test("grant 缺 jti 或 budget 时只注入存在的那项", () => {
  const onlyJti = resolveIdentityHeaders({ email: "a@x" }, { deploymentTenantId: "acme", bindings: {}, grant: { jti: "j9" } });
  assert.equal(onlyJti["x-erp-grant-jti"], "j9");
  assert.equal(onlyJti["x-erp-grant-budget"], undefined);
});

test("伪造 token 验不过 → 不产生委托头", async () => {
  _resetGrantKeyCache();
  // Flip the last base64url char to a DIFFERENT one. Blindly replacing it with
  // "A" is flaky: the EdDSA signature's last char is random and ~1/64 of the
  // time it already IS "A", leaving the token valid and `verifyGrant` returning
  // claims (measured red 2026-11-25 in CI shard 6).
  const base = grant();
  const forged = base.slice(0, -1) + (base.endsWith("A") ? "B" : "A");
  const claims = await verifyGrant(forged, {
    jwksUrl: "http://x/api/jwks", fetchImpl: fetchOk, audiences: ["erp-vertical-api"], warn: () => {},
  });
  assert.equal(claims, null);
  const h = resolveIdentityHeaders(
    { email: "a@x" },
    { deploymentTenantId: "acme", bindings: {}, grant: claims },
  );
  assert.equal(h["x-erp-grant-jti"], undefined);
});

test("有效 token 的 budget 原样透出（不重算）", async () => {
  _resetGrantKeyCache();
  const claims = await verifyGrant(grant(), {
    jwksUrl: "http://x/api/jwks", fetchImpl: fetchOk, audiences: ["erp-vertical-api"], warn: () => {},
  });
  assert.equal(claims.budget.amount, "200");
});
