import assert from "node:assert/strict";
import { test } from "node:test";
import {
  generateKeyPairSync,
  sign as signJwt,
} from "node:crypto";
import { createLogtoAuth, mapGroups } from "../server/logto-auth.js";
import { signSession, verifySessionCookie, verifySignedCookie } from "../server/session.js";

const issuer = "https://logto.test/oidc";
const secret = "test-secret";
const discovery = {
  issuer,
  authorization_endpoint: `${issuer}/auth`,
  token_endpoint: `${issuer}/token`,
  jwks_uri: `${issuer}/jwks`,
  end_session_endpoint: `${issuer}/logout`,
};
const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const jwk = publicKey.export({ format: "jwk" });
const jwks = { keys: [{ ...jwk, kid: "test-key", use: "sig", alg: "ES256" }] };
// Logto's stock tenant key is EC P-384 and signs ES384.
const p384 = generateKeyPairSync("ec", { namedCurve: "secp384r1" });
const p384Jwks = { keys: [{ ...p384.publicKey.export({ format: "jwk" }), kid: "p384-key", use: "sig", alg: "ES384" }] };

function response(body, ok = true) {
  return { ok, status: ok ? 200 : 400, json: async () => body };
}

function config(overrides = {}) {
  return {
    AUTH_MODE: "logto",
    LOGTO_ENDPOINT: issuer,
    LOGTO_APP_ID: "client",
    LOGTO_APP_SECRET: secret,
    LOGTO_CLIENT_TYPE: "confidential",
    SESSION_TTL_HRS: "1",
    resolveSessionSecret: async () => secret,
    ...overrides,
  };
}

function idToken({ nonce, exp = Math.floor(Date.now() / 1000) + 60, claims = {}, key = privateKey, alg = "ES256", kid = "test-key" } = {}) {
  const header = JSON.stringify({ alg, kid, typ: "JWT" });
  const payload = JSON.stringify({
    iss: issuer,
    aud: "client",
    exp,
    nonce,
    email: "user@example.com",
    organizations: ["finddata"],
    organization_roles: ["finddata:admin"],
    ...claims,
  });
  const body = `${Buffer.from(header).toString("base64url")}.${Buffer.from(payload).toString("base64url")}`;
  const hash = alg === "ES384" ? "sha384" : "sha256";
  // JWS signatures are raw r||s, not DER — sign the way a real OP does.
  const signature = signJwt(hash, Buffer.from(body), { key, dsaEncoding: "ieee-p1363" }).toString("base64url");
  return `${body}.${signature}`;
}

function responseStub({ tokenBody = {}, tokenOk = true, jwksBody = jwks } = {}) {
  return async (url) => {
    if (url === discovery.jwks_uri) return response(jwksBody);
    if (url === discovery.token_endpoint) return response(tokenBody, tokenOk);
    return response(discovery);
  };
}

function request(path = "/", headers = {}) {
  const url = new URL(path, "https://paas.test");
  return {
    headers: { host: "paas.test", cookie: "", ...headers },
    protocol: "http",
    query: Object.fromEntries(url.searchParams),
  };
}

function responseRecorder() {
  return {
    appendCalls: [],
    redirectUrl: null,
    append(name, value) {
      this.appendCalls.push({ name, value });
    },
    redirect(value) {
      this.redirectUrl = value;
    },
  };
}

function registerHandlers(auth) {
  const handlers = {};
  auth.register({
    get(path, handler) { handlers[path] = handler; },
    post(path, handler) { handlers[path] = handler; },
  });
  return handlers;
}

function sessionCookie(res) {
  return res.appendCalls.find((call) => call.name === "Set-Cookie" && call.value.startsWith("paas_session="))?.value;
}

// A state cookie is signed in its own type domain; a session cookie value is
// NOT interchangeable (fix-oauth-state-nonce-bypass).
function stateSigned(payload) {
  return signSession({ typ: "oauth_state", ...payload }, secret);
}

test("confidential login and callback issue a verifiable session", async () => {
  const nonce = "nonce";
  const token = idToken({ nonce });
  const calls = [];
  const auth = await createLogtoAuth(config({ fetchImpl: async (url, options) => {
    calls.push({ url, options });
    return responseStub({ tokenBody: { id_token: token } })(url, options);
  } }), {
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return responseStub({ tokenBody: { id_token: token } })(url, options);
    },
  });
  const req = request("/auth/callback?code=code&state=state");
  const stateCookie = stateSigned({ state: "state", nonce, exp: Math.floor(Date.now() / 1000) + 60 });
  req.headers.cookie = `paas_oauth_state=${stateCookie}`;
  const res = responseRecorder();
  const handlers = registerHandlers(auth);
  await handlers["/auth/callback"](req, res);

  assert.equal(res.redirectUrl, "/");
  const cookie = sessionCookie(res);
  assert.ok(cookie);
  const payload = verifySessionCookie(cookie.split(";")[0].split("=").slice(1).join("="), secret);
  assert.deepEqual(payload, {
    email: "user@example.com",
    groups: ["finddata", "finddata:admin"],
    iat: payload.iat,
    exp: payload.exp,
  });
  assert.equal(calls.some((call) => call.url === discovery.jwks_uri), true);
  const exchange = calls.find((call) => call.url === discovery.token_endpoint);
  assert.equal(exchange.options.body.get("client_secret"), secret);
  assert.equal(exchange.options.body.get("code_verifier"), null);
});

test("state mismatch redirects to auth error without a session", async () => {
  const auth = await createLogtoAuth(config(), { fetchImpl: responseStub() });
  const req = request("/auth/callback?code=code&state=wrong");
  req.headers.cookie = `paas_oauth_state=${stateSigned({ state: "right", nonce: "nonce", exp: Math.floor(Date.now() / 1000) + 60 })}`;
  const res = responseRecorder();
  const handlers = registerHandlers(auth);
  await handlers["/auth/callback"](req, res);
  assert.equal(res.redirectUrl, "/?auth_error=state");
  assert.equal(sessionCookie(res), undefined);
});

test("token failure redirects to auth error without a session", async () => {
  const auth = await createLogtoAuth(config(), {
    fetchImpl: responseStub({ tokenBody: { error: "bad code" }, tokenOk: false }),
  });
  const req = request("/auth/callback?code=code&state=state");
  req.headers.cookie = `paas_oauth_state=${stateSigned({ state: "state", nonce: "nonce", exp: Math.floor(Date.now() / 1000) + 60 })}`;
  const res = responseRecorder();
  const handlers = registerHandlers(auth);
  await handlers["/auth/callback"](req, res);
  assert.equal(res.redirectUrl, "/?auth_error=token");
  assert.equal(sessionCookie(res), undefined);
});

test("public client adds PKCE and omits client secret", async () => {
  const auth = await createLogtoAuth(config({ LOGTO_CLIENT_TYPE: "public", LOGTO_APP_SECRET: "" }), {
    fetchImpl: responseStub(),
  });
  const req = request("/auth/login");
  const res = responseRecorder();
  const handlers = registerHandlers(auth);
  await handlers["/auth/login"](req, res);
  const url = new URL(res.redirectUrl);
  const state = url.searchParams.get("state");
  const stateCookie = res.appendCalls.find((call) => call.name === "Set-Cookie" && call.value.startsWith("paas_oauth_state="))?.value;
  assert.ok(stateCookie);
  const statePayload = verifySignedCookie(stateCookie.split(";")[0].split("=").slice(1).join("="), secret);
  assert.equal(statePayload.state, state);
  assert.equal(typeof statePayload.codeVerifier, "string");
});

test("public callback exchanges code without a secret", async () => {
  const nonce = "nonce";
  const verifier = "verifier";
  const calls = [];
  const auth = await createLogtoAuth(config({ LOGTO_CLIENT_TYPE: "public", LOGTO_APP_SECRET: "" }), {
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return responseStub({ tokenBody: { id_token: idToken({ nonce }) } })(url, options);
    },
  });
  const req = request("/auth/callback?code=code&state=state");
  req.headers.cookie = `paas_oauth_state=${stateSigned({ state: "state", nonce, codeVerifier: verifier, exp: Math.floor(Date.now() / 1000) + 60 })}`;
  const res = responseRecorder();
  const handlers = registerHandlers(auth);
  await handlers["/auth/callback"](req, res);
  const exchange = calls.find((call) => call.url === discovery.token_endpoint);
  assert.equal(exchange.options.body.get("code_verifier"), verifier);
  assert.equal(exchange.options.body.get("client_secret"), null);
  assert.ok(sessionCookie(res));
});

test("sliding renewal refreshes near-expiry cookies only", async () => {
  const auth = await createLogtoAuth(config(), { fetchImpl: responseStub() });
  const now = Math.floor(Date.now() / 1000);
  const nearExpiry = signSession({ email: "user@example.com", groups: ["admin"], iat: now, exp: now + 30 * 60 }, secret);
  const fresh = signSession({ email: "user@example.com", groups: ["admin"], iat: now, exp: now + 60 * 60 }, secret);
  const nearRes = responseRecorder();
  const freshRes = responseRecorder();
  assert.ok(auth.authenticate(request("/", { cookie: `paas_session=${nearExpiry}` }), nearRes));
  auth.authenticate(request("/", { cookie: `paas_session=${fresh}` }), freshRes);
  assert.ok(sessionCookie(nearRes));
  assert.equal(sessionCookie(freshRes), undefined);
});

test("organization claims map to groups", () => {
  assert.deepEqual(mapGroups({ organizations: ["finddata"], organization_roles: ["finddata:legal"] }), ["finddata", "finddata:legal"]);
});

// fix-logto-role-group-mapping: a role's namespace is not a platform group.
// The old `split(":").pop()` turned `finance:admin` into the platform admin
// group — an unrelated sub-group could grant deployment administration.
test("a namespaced role never shortens into a platform group", () => {
  assert.deepEqual(mapGroups({ organization_roles: ["finance:admin"] }), ["finance:admin"]);
  assert.ok(!mapGroups({ organization_roles: ["finance:admin"] }).includes("admin"));
});

test("case is normalized for organizations and role names", () => {
  assert.deepEqual(mapGroups({ organizations: ["FindData"], organization_roles: ["Legal"] }), ["finddata", "legal"]);
});

test("a literal admin role still grants admin", () => {
  assert.deepEqual(mapGroups({ organization_roles: ["admin"] }), ["admin"]);
});

test("Creator maps to the creators group", () => {
  assert.deepEqual(mapGroups({ organization_roles: ["Creator"] }), ["creators"]);
});

test("empty and non-string claims never create empty groups", () => {
  assert.deepEqual(mapGroups({ organizations: [null, "", "  "], organization_roles: [null, "", " "] }), []);
});

function callbackRequest(nonce) {
  const req = request("/auth/callback?code=code&state=state");
  req.headers.cookie = `paas_oauth_state=${stateSigned({ state: "state", nonce, exp: Math.floor(Date.now() / 1000) + 60 })}`;
  return req;
}

test("ES384 ID tokens verify (Logto's stock algorithm)", async () => {
  const nonce = "nonce";
  const token = idToken({ nonce, key: p384.privateKey, alg: "ES384", kid: "p384-key" });
  const auth = await createLogtoAuth(config(), {
    fetchImpl: responseStub({ tokenBody: { id_token: token }, jwksBody: p384Jwks }),
  });
  const res = responseRecorder();
  await registerHandlers(auth)["/auth/callback"](callbackRequest(nonce), res);
  assert.equal(res.redirectUrl, "/");
  assert.ok(sessionCookie(res));
});

test("a tampered ES384 signature is rejected", async () => {
  const nonce = "nonce";
  const [header, payload, encodedSignature] = idToken({ nonce, key: p384.privateKey, alg: "ES384", kid: "p384-key" }).split(".");
  const signature = Buffer.from(encodedSignature, "base64url");
  signature[0] ^= 0x01;
  const tampered = `${header}.${payload}.${signature.toString("base64url")}`;
  const auth = await createLogtoAuth(config(), {
    fetchImpl: responseStub({ tokenBody: { id_token: tampered }, jwksBody: p384Jwks }),
  });
  const res = responseRecorder();
  await registerHandlers(auth)["/auth/callback"](callbackRequest(nonce), res);
  assert.equal(res.redirectUrl, "/?auth_error=token");
  assert.equal(sessionCookie(res), undefined);
});

test("an unknown ID-token algorithm is rejected", async () => {
  const nonce = "nonce";
  const token = idToken({ nonce, key: p384.privateKey, alg: "HS256", kid: "p384-key" });
  const auth = await createLogtoAuth(config(), {
    fetchImpl: responseStub({ tokenBody: { id_token: token }, jwksBody: p384Jwks }),
  });
  const res = responseRecorder();
  await registerHandlers(auth)["/auth/callback"](callbackRequest(nonce), res);
  assert.equal(res.redirectUrl, "/?auth_error=token");
  assert.equal(sessionCookie(res), undefined);
});

test("RS256 ID tokens still verify", async () => {
  const nonce = "nonce";
  const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const rsaJwks = { keys: [{ ...rsa.publicKey.export({ format: "jwk" }), kid: "rsa-key", use: "sig", alg: "RS256" }] };
  const token = idToken({ nonce, key: rsa.privateKey, alg: "RS256", kid: "rsa-key" });
  const auth = await createLogtoAuth(config(), {
    fetchImpl: responseStub({ tokenBody: { id_token: token }, jwksBody: rsaJwks }),
  });
  const res = responseRecorder();
  await registerHandlers(auth)["/auth/callback"](callbackRequest(nonce), res);
  assert.equal(res.redirectUrl, "/");
  assert.ok(sessionCookie(res));
});

// ── rd carry-through + ui_locales (deployment branding change) ──────────────

function loginRequest(query = {}) {
  const req = request("/auth/login");
  req.query = query;
  return req;
}

test("login carries rd and ui_locales into the state cookie and the redirect", async () => {
  const auth = await createLogtoAuth(config(), { fetchImpl: responseStub() });
  const res = responseRecorder();
  await registerHandlers(auth)["/auth/login"](loginRequest({ rd: "/chat/abc123", ui_locales: "zh-CN" }), res);
  const url = new URL(res.redirectUrl);
  assert.equal(url.searchParams.get("ui_locales"), "zh-CN");
  const stateCookie = res.appendCalls.find((call) => call.name === "Set-Cookie" && call.value.startsWith("paas_oauth_state="))?.value;
  assert.ok(stateCookie);
  const statePayload = verifySignedCookie(stateCookie.split(";")[0].split("=").slice(1).join("="), secret);
  assert.equal(statePayload.rd, "/chat/abc123");
});

// Regression: the roles scope is what makes a role NAME reach mapGroups().
// Without it the ID token carries organization IDs only, and no ADMIN_GROUPS
// entry can ever match.
test("login requests both the organizations and the organization_roles scope", async () => {
  const auth = await createLogtoAuth(config(), { fetchImpl: responseStub() });
  const res = responseRecorder();
  await registerHandlers(auth)["/auth/login"](loginRequest({}), res);
  const scope = new URL(res.redirectUrl).searchParams.get("scope").split(" ");
  assert.ok(scope.includes("urn:logto:scope:organizations"), res.redirectUrl);
  assert.ok(scope.includes("urn:logto:scope:organization_roles"), res.redirectUrl);
});

test("invalid rd and ui_locales values are dropped, not rejected", async () => {
  const auth = await createLogtoAuth(config(), { fetchImpl: responseStub() });
  const res = responseRecorder();
  await registerHandlers(auth)["/auth/login"](loginRequest({ rd: "https://evil.example", ui_locales: "xx-TOOLONGVALUE" }), res);
  const url = new URL(res.redirectUrl);
  assert.equal(url.searchParams.get("ui_locales"), null);
  const stateCookie = res.appendCalls.find((call) => call.name === "Set-Cookie" && call.value.startsWith("paas_oauth_state="))?.value;
  const statePayload = verifySignedCookie(stateCookie.split(";")[0].split("=").slice(1).join("="), secret);
  assert.equal(statePayload.rd, "/");
});

// The web client passes window.location.href, so rd arrives absolute. It must
// survive as a path (regression: every post-login redirect landed on "/").
test("same-origin absolute rd is reduced to its path, cross-origin is dropped", async () => {
  const auth = await createLogtoAuth(config(), { fetchImpl: responseStub({ tokenBody: { id_token: idToken({ nonce: "nonce" }) } }) });
  const handlers = registerHandlers(auth);
  const cases = [
    ["http://paas.test/settings/account?tab=1#x", "/settings/account?tab=1#x"],
    ["https://paas.test/settings/account", "/"], // origin is scheme+host+port: proxy misconfig → safe fallback
    ["https://evil.example/settings/account", "/"],
    ["//evil.example/x", "/"],
  ];
  for (const [rd, expected] of cases) {
    const req = request("/auth/callback?code=code&state=state");
    req.headers.cookie = `paas_oauth_state=${stateSigned({ state: "state", nonce: "nonce", rd, exp: Math.floor(Date.now() / 1000) + 60 })}`;
    const res = responseRecorder();
    await handlers["/auth/callback"](req, res);
    assert.equal(res.redirectUrl, expected, `rd=${rd}`);
  }
});

test("callback redirects to the carried rd after a successful exchange", async () => {
  const nonce = "nonce";
  const auth = await createLogtoAuth(config(), {
    fetchImpl: responseStub({ tokenBody: { id_token: idToken({ nonce }) } }),
  });
  const req = request("/auth/callback?code=code&state=state");
  req.headers.cookie = `paas_oauth_state=${stateSigned({ state: "state", nonce, rd: "/chat/abc123", exp: Math.floor(Date.now() / 1000) + 60 })}`;
  const res = responseRecorder();
  await registerHandlers(auth)["/auth/callback"](req, res);
  assert.equal(res.redirectUrl, "/chat/abc123");
  assert.ok(sessionCookie(res));
});

test("callback falls back to / for invalid, protocol-relative, or missing rd", async () => {
  const auth = await createLogtoAuth(config(), { fetchImpl: responseStub({ tokenBody: { id_token: idToken({ nonce: "nonce" }) } }) });
  const handlers = registerHandlers(auth);
  for (const rd of ["https://evil.example", "//evil.example", undefined, "relative/path"]) {
    const req = request("/auth/callback?code=code&state=state");
    const payload = { state: "state", nonce: "nonce", exp: Math.floor(Date.now() / 1000) + 60 };
    if (rd !== undefined) payload.rd = rd;
    req.headers.cookie = `paas_oauth_state=${stateSigned(payload)}`;
    const res = responseRecorder();
    await handlers["/auth/callback"](req, res);
    assert.equal(res.redirectUrl, "/", `rd=${rd}`);
  }
});

test("logout clears the cookie and returns through Logto with client_id (post-logout redirect honored)", async () => {
  const auth = await createLogtoAuth(config({ LOGTO_END_SESSION: "true" }), { fetchImpl: responseStub() });
  const res = responseRecorder();
  await registerHandlers(auth)["/api/auth/logout"](request("/api/auth/logout"), res);
  assert.ok(res.appendCalls.some((c) => c.name === "Set-Cookie" && c.value.startsWith("paas_session=;")), "session cookie cleared");
  const url = new URL(res.redirectUrl);
  assert.equal(`${url.origin}${url.pathname}`, `${issuer}/logout`);
  // Without client_id Logto dead-ends on its sign-out success page (probed
  // live 2026-10-03) — the parameter is the difference between "back to the
  // app, signed out" and "stuck on auth.example".
  assert.equal(url.searchParams.get("client_id"), "client");
  assert.equal(url.searchParams.get("post_logout_redirect_uri"), "http://paas.test/");
});

test("logout without end-session support just goes home", async () => {
  const auth = await createLogtoAuth(config({ LOGTO_END_SESSION: "false" }), { fetchImpl: responseStub() });
  const res = responseRecorder();
  await registerHandlers(auth)["/api/auth/logout"](request("/api/auth/logout"), res);
  assert.equal(res.redirectUrl, "/");
});

// ── Boot-time discovery resilience (2026-11-08 live CrashLoop) ──────────────
// A single 10s timeout at boot used to exit the process, so kubelet restarted
// the whole platform (every cell with it). Transient classes are retried;
// semantic failures still fail fast.

test("discovery retries a transient timeout instead of killing the boot", async () => {
  let calls = 0;
  const auth = await createLogtoAuth(
    config({ LOGTO_DISCOVERY_BACKOFF_MS: "1" }),
    {
      fetchImpl: async (url) => {
        calls += 1;
        if (url.includes("openid-configuration") && calls === 1) {
          const err = new Error("outbound fetch timed out after 10000ms");
          err.name = "FetchTimeoutError";
          err.code = "FETCH_TIMEOUT";
          err.retryable = true;
          throw err;
        }
        if (url.includes("openid-configuration")) return response(discovery);
        return response(jwks);
      },
    },
  );
  assert.ok(auth, "auth was created after the retry");
  assert.equal(calls, 3, "one failed attempt + discovery + jwks");
});

test("discovery retries a transient 503", async () => {
  let first = true;
  const auth = await createLogtoAuth(config({ LOGTO_DISCOVERY_BACKOFF_MS: "1" }), {
    fetchImpl: async (url) => {
      if (url.includes("openid-configuration")) {
        if (first) {
          first = false;
          // transient class: 503 (isRetryableHttpStatus), not the 400 the
          // generic helper produces
          return { ok: false, status: 503, json: async () => ({ error: "unavailable" }) };
        }
        return response(discovery);
      }
      return response(jwks);
    },
  });
  assert.ok(auth);
});

test("a semantic 4xx still fails fast (no retry, loud config error)", async () => {
  let calls = 0;
  await assert.rejects(
    createLogtoAuth(config({ LOGTO_DISCOVERY_BACKOFF_MS: "1" }), {
      fetchImpl: async (url) => {
        calls += 1;
        if (url.includes("openid-configuration")) {
          const res = response({ error: "bad client" }, false);
          res.status = 400;
          return res;
        }
        return response(jwks);
      },
    }),
    /Logto HTTP 400/,
  );
  assert.equal(calls, 1, "a 400 must not be retried");
});

test("a permanently unreachable discovery degrades in-process, retries bounded per window", async () => {
  // Contract change (platform-idp-degraded-boot): an unreachable IdP no longer
  // exits the process — createLogtoAuth resolves DEGRADED (login routes 503,
  // non-login routes served, background retry). The boundedness that still
  // holds is per-attempt: exactly LOGTO_DISCOVERY_ATTEMPTS tries before the
  // call settles into degraded mode.
  let calls = 0;
  const auth = await createLogtoAuth(
    config({ LOGTO_DISCOVERY_ATTEMPTS: "3", LOGTO_DISCOVERY_BACKOFF_MS: "1" }),
    {
      fetchImpl: async (url) => {
        if (url.includes("openid-configuration")) {
          calls += 1;
          throw new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } });
        }
        return response(jwks);
      },
    },
  );
  assert.equal(calls, 3, "exactly LOGTO_DISCOVERY_ATTEMPTS attempts");
  // The degraded contract: a login route answers 503 with the named code. Capture
  // the handlers register() mounts without express (same helper shape as
  // server/logto-auth.test.js's mount()).
  assert.equal(typeof auth.register, "function", "degraded auth still registers routes");
  const routes = {};
  auth.register({
    get: (p, h) => { routes[`GET ${p}`] = h; },
    post: (p, h) => { routes[`POST ${p}`] = h; },
  });
  const res = { statusCode: 200, body: null, headers: {},
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
    send(b) { this.body = b; return this; },
    setHeader() {}, end() {}, redirect() {}, cookie() {}, clearCookie() {} };
  await routes["GET /auth/login"]({ query: {}, headers: { cookie: "" } }, res);
  assert.equal(res.statusCode, 503);
  assert.equal(res.body?.error, "idp_unreachable");
});

// ── fix-oauth-state-nonce-bypass ────────────────────────────────────────────
// The state cookie and the session cookie used the same signer, and the
// comparison passed when BOTH sides were undefined. A session-shaped payload
// (or a callback with no `state` query) must never satisfy the state check.

test("callback rejects a missing state parameter even with a signed cookie", async () => {
  const auth = await createLogtoAuth(config(), { fetchImpl: responseStub({ tokenBody: { id_token: idToken({ nonce: "nonce" }) } }) });
  const req = request("/auth/callback?code=code"); // no state
  // A valid session cookie value: same secret, same format, no `state` field.
  req.headers.cookie = `paas_oauth_state=${signSession({ email: "attacker@example.com", groups: [], exp: Math.floor(Date.now() / 1000) + 60 }, secret)}`;
  const res = responseRecorder();
  await registerHandlers(auth)["/auth/callback"](req, res);
  assert.equal(res.redirectUrl, "/?auth_error=state");
  assert.equal(sessionCookie(res), undefined);
});

test("callback rejects a state-typed cookie with an empty state", async () => {
  const auth = await createLogtoAuth(config(), { fetchImpl: responseStub() });
  const req = request("/auth/callback?code=code"); // no state
  req.headers.cookie = `paas_oauth_state=${stateSigned({ state: "", nonce: "nonce", exp: Math.floor(Date.now() / 1000) + 60 })}`;
  const res = responseRecorder();
  await registerHandlers(auth)["/auth/callback"](req, res);
  assert.equal(res.redirectUrl, "/?auth_error=state");
  assert.equal(sessionCookie(res), undefined);
});

test("callback requires a nonce in the state cookie and the ID token", async () => {
  const auth = await createLogtoAuth(config(), {
    fetchImpl: responseStub({ tokenBody: { id_token: idToken({ nonce: undefined }) } }),
  });
  const req = request("/auth/callback?code=code&state=state");
  req.headers.cookie = `paas_oauth_state=${stateSigned({ state: "state", exp: Math.floor(Date.now() / 1000) + 60 })}`; // no nonce
  const res = responseRecorder();
  await registerHandlers(auth)["/auth/callback"](req, res);
  assert.equal(res.redirectUrl, "/?auth_error=token");
  assert.equal(sessionCookie(res), undefined);
});

// ── fix-session-revocation ──────────────────────────────────────────────────
// Stateless cookies used to be valid until exp, and slideCookie could renew
// them forever. Sessions now carry iat, have an absolute cap, and logout
// revokes the server-side epoch for that identity.

function sessionFor(email, { iat, exp } = {}) {
  const now = Math.floor(Date.now() / 1000);
  return signSession({ email, groups: ["admin"], iat: iat ?? now, exp: exp ?? now + 60 * 60 }, secret);
}

test("logout revokes an already-issued session cookie", async () => {
  const auth = await createLogtoAuth(config(), { fetchImpl: responseStub() });
  // iat one second before logout: revocation epoch is in seconds and same-second
  // mint (iat == revoked) is deliberately allowed, so backdate past it.
  const cookie = sessionFor("user@example.com", { iat: Math.floor(Date.now() / 1000) - 1 });
  const res = responseRecorder();
  await registerHandlers(auth)["/api/auth/logout"](request("/api/auth/logout", { cookie: `paas_session=${cookie}` }), res);
  assert.equal(auth.authenticate(request("/", { cookie: `paas_session=${cookie}` }), responseRecorder()), null);
});

test("sessions without iat are rejected (absolute lifetime baseline)", async () => {
  const auth = await createLogtoAuth(config(), { fetchImpl: responseStub() });
  const now = Math.floor(Date.now() / 1000);
  const legacy = signSession({ email: "user@example.com", groups: ["admin"], exp: now + 3600 }, secret);
  assert.equal(auth.authenticate(request("/", { cookie: `paas_session=${legacy}` }), responseRecorder()), null);
});

test("sessions past the absolute cap are rejected", async () => {
  const auth = await createLogtoAuth(config(), { fetchImpl: responseStub() });
  const now = Math.floor(Date.now() / 1000);
  const old = sessionFor("user@example.com", { iat: now - 2 * 3600, exp: now + 3600 });
  assert.equal(auth.authenticate(request("/", { cookie: `paas_session=${old}` }), responseRecorder()), null);
});

test("sliding renewal never pushes a session past the absolute cap", async () => {
  const auth = await createLogtoAuth(config(), { fetchImpl: responseStub() });
  const now = Math.floor(Date.now() / 1000);
  const iat = now - 50 * 60;
  const cookie = sessionFor("user@example.com", { iat, exp: now + 5 * 60 });
  const res = responseRecorder();
  assert.ok(auth.authenticate(request("/", { cookie: `paas_session=${cookie}` }), res));
  const renewed = sessionCookie(res);
  assert.ok(renewed, "near-expiry session slides");
  const expires = Date.parse(renewed.match(/Expires=([^;]+)/)[1]) / 1000;
  assert.ok(expires <= iat + 60 * 60, `renewed exp ${expires} must not exceed absolute cap ${iat + 60 * 60}`);
});
