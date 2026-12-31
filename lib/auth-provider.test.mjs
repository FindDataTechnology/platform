// openspec: cross-machine-expose — 可插拔鉴权层单测（纯逻辑 + 本地 mock OIDC）。
// Run: node --test lib/auth-provider.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  resolveAuthConfig,
  createAuthProvider,
  verifySessionToken,
  signSessionToken,
  verifyIdToken,
  isLoopbackAddress,
  isDirectLoopbackRequest,
  addressInTrustedList,
  parseCookies,
} from "./auth-provider.js";

const tmpDir = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `facet-auth-${tag}-`));

test("resolveAuthConfig: 无配置默认 local（开源默认不走 Logto）", () => {
  const c = resolveAuthConfig({});
  assert.equal(c.mode, "local");
  assert.equal(c.source, "default");
});

test("resolveAuthConfig: 配了 LOGTO → oidc + preset logto；显式 FACET_AUTH_MODE 优先", () => {
  const c = resolveAuthConfig({ LOGTO_ENDPOINT: "https://id.example/oidc", LOGTO_APP_ID: "app1" });
  assert.equal(c.mode, "oidc");
  assert.equal(c.oidc.preset, "logto");
  assert.equal(c.oidc.issuer, "https://id.example/oidc");
  const f = resolveAuthConfig({ FACET_AUTH_MODE: "forward-auth", LOGTO_ENDPOINT: "https://id.example/oidc", LOGTO_APP_ID: "a", FACET_AUTH_TRUSTED_PROXIES: "10.0.0.0/8, 192.168.1.5" });
  assert.equal(f.mode, "forward-auth");
  assert.deepEqual(f.forwardAuth.trustedProxies, ["10.0.0.0/8", "192.168.1.5"]);
});

test("resolveAuthConfig: 未知模式 / oidc 缺配置 都 fail-fast", () => {
  assert.throws(() => resolveAuthConfig({ FACET_AUTH_MODE: "ldap" }), /不受支持/);
  assert.throws(() => resolveAuthConfig({ FACET_AUTH_MODE: "oidc" }), /OIDC_ISSUER/);
});

test("loopback 识别与可信代理匹配", () => {
  assert.equal(isLoopbackAddress("127.0.0.1"), true);
  assert.equal(isLoopbackAddress("::ffff:127.0.0.1"), true);
  assert.equal(isLoopbackAddress("198.51.100.2"), false);
  assert.equal(addressInTrustedList("127.0.0.1", []), true);
  assert.equal(addressInTrustedList("198.51.100.2", []), false);
  assert.equal(addressInTrustedList("198.51.100.2", ["198.51.100.0/10"]), true);
  assert.equal(addressInTrustedList("10.9.8.7", ["10.0.0.0/8"]), true);
  assert.equal(addressInTrustedList("11.9.8.7", ["10.0.0.0/8"]), false);
  const direct = { socket: { remoteAddress: "127.0.0.1" }, headers: { host: "127.0.0.1:3155" } };
  const viaProxy = { socket: { remoteAddress: "127.0.0.1" }, headers: { host: "chengs-mac.mesh.finddata.cn:3155" } };
  assert.equal(isDirectLoopbackRequest(direct), true);
  assert.equal(isDirectLoopbackRequest(viaProxy), false);
});

test("会话令牌签名/验签/过期", () => {
  const secret = "s".repeat(40);
  const tok = signSessionToken({ email: "a@b.c", exp: Math.floor(Date.now() / 1000) + 60 }, secret);
  assert.equal(verifySessionToken(tok, secret).ok, true);
  assert.equal(verifySessionToken(`${tok}x`, secret).error, "bad-signature");
  const expired = signSessionToken({ email: "a@b.c", exp: 1 }, secret);
  assert.equal(verifySessionToken(expired, secret).error, "expired");
  assert.equal(parseCookies("a=1; facet_auth=fs1.x.y").facet_auth, "fs1.x.y");
});

test("local provider: bootstrap → 首次登录建管理员 → cookie whoami；回环隐式 owner；非回环必须登录", async () => {
  const dir = tmpDir("local");
  const auth = createAuthProvider({ config: resolveAuthConfig({ FACET_AUTH_MODE: "local" }), dataDir: dir });
  assert.equal(auth.describe().bootstrapRequired, true);
  // bootstrap 之前：本机直连的隐式 owner 是占位账号 owner@local
  assert.equal((await auth.whoami({ socket: { remoteAddress: "127.0.0.1" }, headers: { host: "127.0.0.1:3155" } })).email, "owner@local");
  const token = auth.readBootstrapToken();
  assert.match(token, /^fbt_[0-9a-f]+$/);
  // 错令牌
  const bad = await auth.loginLocal({ email: "me@example.com", password: "password123", bootstrapToken: "wrong" });
  assert.equal(bad.ok, false);
  // 短密码
  const short = await auth.loginLocal({ email: "me@example.com", password: "123", bootstrapToken: token });
  assert.equal(short.ok, false);
  // 正确 bootstrap
  const ok = await auth.loginLocal({ email: "Me@Example.com", password: "password123", bootstrapToken: token });
  assert.equal(ok.ok, true);
  assert.equal(ok.user.email, "me@example.com");
  assert.match(ok.cookie, /facet_auth=fs1\./);
  assert.equal(auth.describe().bootstrapRequired, false);
  assert.equal(auth.readBootstrapToken(), null);
  // 再次登录（错误/正确口令）
  const wrong = await auth.loginLocal({ email: "me@example.com", password: "nope-nope" });
  assert.equal(wrong.ok, false);
  const again = await auth.loginLocal({ email: "me@example.com", password: "password123" });
  assert.equal(again.ok, true);
  // cookie whoami：非回环 Host（如 tailscale serve 转进来的）也认登录会话
  const cookieVal = /facet_auth=([^;]+)/.exec(ok.cookie)[1];
  const viaProxy = { socket: { remoteAddress: "127.0.0.1" }, headers: { host: "mac.example:3155", cookie: `facet_auth=${cookieVal}` } };
  const who = await auth.whoami(viaProxy);
  assert.equal(who.email, "me@example.com");
  assert.equal(who.via, "local");
  // 非回环 Host 且无 cookie → null
  assert.equal(await auth.whoami({ socket: { remoteAddress: "127.0.0.1" }, headers: { host: "mac.example:3155" } }), null);
  // 本机直连（回环 + 回环 Host）无 cookie → 隐式 owner：bootstrap 后即建好的管理员账号
  const localWho = await auth.whoami({ socket: { remoteAddress: "127.0.0.1" }, headers: { host: "127.0.0.1:3155" } });
  assert.equal(localWho.email, "me@example.com");
  assert.equal(localWho.via, "loopback");
});

test("forward-auth provider: 只信可信代理 + 可选共享密钥头", async () => {
  const auth = createAuthProvider({
    config: resolveAuthConfig({
      FACET_AUTH_MODE: "forward-auth",
      FACET_AUTH_TRUSTED_PROXIES: "198.51.100.0/10",
      FACET_AUTH_FA_SECRET: "proxy-secret",
    }),
    dataDir: tmpDir("fa"),
  });
  const req = (addr, headers) => ({ socket: { remoteAddress: addr }, headers });
  // 不可信来源：即使有身份头也不认
  assert.equal(await auth.whoami(req("1.2.3.4", { "x-auth-request-email": "u@corp.com", "x-facet-proxy-secret": "proxy-secret" })), null);
  // 可信来源缺密钥头：不认
  assert.equal(await auth.whoami(req("198.51.100.9", { "x-auth-request-email": "u@corp.com" })), null);
  // 可信来源 + 密钥头 + 身份头：认（组来自头）
  const who = await auth.whoami(req("198.51.100.9", { "x-auth-request-email": "U@corp.com", "x-facet-proxy-secret": "proxy-secret", "x-auth-request-groups": "admins, devs" }));
  assert.equal(who.email, "u@corp.com");
  assert.deepEqual(who.groups, ["admins", "devs"]);
  assert.equal(who.provider, "forward-auth");
});

test("tailscale provider: 只认本机 tailscale serve 转进来的身份头，support allow 列表", async () => {
  const auth = createAuthProvider({
    config: resolveAuthConfig({ FACET_AUTH_MODE: "tailscale", FACET_AUTH_TS_ALLOW: "me@example.com,@corp.com" }),
    dataDir: tmpDir("ts"),
  });
  const req = (addr, login) => ({ socket: { remoteAddress: addr }, headers: login ? { "tailscale-user-login": login } : {} });
  assert.equal(await auth.whoami(req("198.51.100.10", "me@example.com")), null); // 非回环，不认
  assert.equal((await auth.whoami(req("127.0.0.1", "me@example.com"))).email, "me@example.com");
  assert.equal((await auth.whoami(req("127.0.0.1", "x@corp.com"))).email, "x@corp.com");
  assert.equal(await auth.whoami(req("127.0.0.1", "evil@gmail.com")), null);
  assert.equal(await auth.whoami(req("127.0.0.1", undefined)), null);
});

test("none provider: 只有本机直连才算 owner，任何代理头都不认", async () => {
  const auth = createAuthProvider({ config: resolveAuthConfig({ FACET_AUTH_MODE: "none" }), dataDir: tmpDir("none") });
  assert.equal((await auth.whoami({ socket: { remoteAddress: "127.0.0.1" }, headers: { host: "127.0.0.1:1" } })).email, "owner@local");
  assert.equal(await auth.whoami({ socket: { remoteAddress: "127.0.0.1" }, headers: { host: "x.example" } }), null);
  assert.equal(await auth.whoami({ socket: { remoteAddress: "198.51.100.2" }, headers: { host: "127.0.0.1:1" } }), null);
});

function makeRsaIdToken({ kid = "k1", iss = "https://id.example/oidc", aud = "client-1", exp = Math.floor(Date.now() / 1000) + 300, email = "sso@corp.com" } = {}) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid, use: "sig", alg: "RS256" };
  const header = Buffer.from(JSON.stringify({ alg: "RS256", kid, typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({ iss, aud, sub: "sub-1", email, name: "SSO User", exp, iat: exp - 300 })).toString("base64url");
  const sig = crypto.sign("RSA-SHA256", Buffer.from(`${header}.${payload}`), privateKey).toString("base64url");
  return { token: `${header}.${payload}.${sig}`, jwks: { keys: [jwk] } };
}

test("oidc: verifyIdToken 真验签（RS256/JWKS）+ iss/aud/exp 校验；篡改/过期/错 aud 均拒", () => {
  const { token, jwks } = makeRsaIdToken();
  const ok = verifyIdToken(token, { issuer: "https://id.example/oidc/", clientId: "client-1", jwks });
  assert.equal(ok.ok, true);
  assert.equal(ok.claims.email, "sso@corp.com");
  assert.equal(verifyIdToken(token, { issuer: "https://id.example/oidc", clientId: "other", jwks }).error, "bad-audience");
  assert.equal(verifyIdToken(token, { issuer: "https://evil.example", clientId: "client-1", jwks }).error, "bad-issuer");
  const expired = makeRsaIdToken({ exp: Math.floor(Date.now() / 1000) - 3600 });
  assert.equal(verifyIdToken(expired.token, { issuer: "https://id.example/oidc", clientId: "client-1", jwks: expired.jwks }).error, "expired");
  const tampered = `${token.slice(0, -4)}AAAA`;
  assert.equal(verifyIdToken(tampered, { issuer: "https://id.example/oidc", clientId: "client-1", jwks }).error, "bad-signature");
  assert.equal(verifyIdToken("a.b", { issuer: "x", clientId: "y", jwks }).error, "malformed");
});

test("oidc: discovery + PKCE 换码（注入 fetch 的本地 stub），不依赖真实 IdP", async () => {
  const { token, jwks } = makeRsaIdToken({ iss: "https://id.example/oidc" });
  const seen = {};
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith("/.well-known/openid-configuration")) {
      return { ok: true, json: async () => ({ authorization_endpoint: "https://id.example/oidc/auth", token_endpoint: "https://id.example/oidc/token", jwks_uri: "https://id.example/oidc/jwks" }) };
    }
    if (String(url).endsWith("/jwks")) return { ok: true, json: async () => jwks };
    if (String(url).endsWith("/token")) {
      seen.body = init.body.toString();
      return { ok: true, json: async () => ({ id_token: token, access_token: "at" }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const auth = createAuthProvider({
    config: resolveAuthConfig({ FACET_AUTH_MODE: "oidc", OIDC_ISSUER: "https://id.example/oidc", OIDC_CLIENT_ID: "client-1", OIDC_CLIENT_SECRET: "sec" }),
    dataDir: tmpDir("oidc"),
    fetchImpl,
  });
  const url = await auth.oidcAuthorizeUrl({ redirectUri: "http://127.0.0.1/cb", state: "st", nonce: "n", codeChallenge: "ch" });
  assert.match(url, /response_type=code/);
  assert.match(url, /code_challenge_method=S256/);
  assert.match(url, /client_id=client-1/);
  const out = await auth.oidcExchangeCode({ code: "c1", redirectUri: "http://127.0.0.1/cb", codeVerifier: "ver" });
  assert.equal(out.ok, true);
  assert.equal(out.user.email, "sso@corp.com");
  assert.match(seen.body, /grant_type=authorization_code/);
  assert.match(seen.body, /code_verifier=ver/);
  assert.match(seen.body, /client_secret=sec/);
});
