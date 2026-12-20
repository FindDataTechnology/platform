// fix-logto-revocation-epoch — revocation epoch must be stored in seconds to
// match JWT `iat`, so a same-second logout does not revoke a fresh re-login.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createLogtoAuth } from "../server/logto-auth.js";
import { signSession } from "../server/session.js";

const SECRET = "test-session-secret";
const EMAIL = "user@example.com";

function fakeFetch() {
  return async (url) => {
    if (String(url).includes("jwks")) return { ok: true, status: 200, json: async () => ({ keys: [] }) };
    return {
      ok: true,
      status: 200,
      json: async () => ({
        authorization_endpoint: "https://logto.example/oidc/auth",
        token_endpoint: "https://logto.example/oidc/token",
        jwks_uri: "https://logto.example/oidc/jwks",
      }),
    };
  };
}

async function makeAuth() {
  return createLogtoAuth(
    {
      AUTH_MODE: "logto",
      LOGTO_ENDPOINT: "https://logto.example",
      LOGTO_APP_ID: "app",
      LOGTO_APP_SECRET: "secret",
      resolveSessionSecret: async () => SECRET,
    },
    { fetchImpl: fakeFetch() },
  );
}

// A cookie carrying an explicitly chosen iat (seconds), signed with SECRET.
function cookieWith(iat, exp = iat + 3600) {
  return `paas_session=${signSession({ email: EMAIL, groups: [], iat, exp }, SECRET)}`;
}

async function logout(auth, cookieHeader) {
  const routes = {};
  auth.register({ get: (p, h) => (routes[p] = h), post: (p, h) => (routes[p] = h) });
  const res = { appended: [], append(v) { this.appended.push(v); }, redirect(to) { this.redirected = to; } };
  await routes["/api/auth/logout"]({ headers: { cookie: cookieHeader }, secure: false }, res);
}

test("same-second re-login after logout is accepted (epoch is seconds)", async (t) => {
  const nowMs = 1_700_000_000_123;
  t.mock.timers.enable({ apis: ["Date"], now: nowMs });
  const nowSec = Math.floor(nowMs / 1000);

  const auth = await makeAuth();
  // A token minted 5s before logout: must die on logout.
  const oldCookie = cookieWith(nowSec - 5);
  assert.ok(auth.userFromCookie(oldCookie, nowMs), "pre-logout token should verify");

  await logout(auth, oldCookie);

  // Negative: the pre-logout token is now revoked.
  assert.equal(auth.userFromCookie(oldCookie, nowMs), null, "pre-logout token must be rejected");

  // Positive: a token minted in the same second as logout (iat == epoch) passes.
  const freshCookie = cookieWith(nowSec);
  assert.ok(
    auth.userFromCookie(freshCookie, nowMs),
    "same-second re-login must not be revoked",
  );
  t.mock.timers.reset();
});
