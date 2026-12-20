// ── Gateway identity path (shared by gateway/index.js and router-entry.js) ────
//
// The deployment has ONE identity story: a verified Logto browser session
// (cookie), or a mini-program/app platform JWT (account identity, minted from
// an openid or Ed25519 device binding). Every front door MUST reuse it — a door
// that re-implements Logto-only auth silently 401s the mini program and the
// universal client, which look like random session drops to those users.
//
// Extracted verbatim from gateway/index.js (park-platform-cells-across-nodes
// 4.1). The factory construction below is byte-for-byte the same config; the
// only change is that both entrypoints now build it here instead of one
// keeping a private copy.

import path from "node:path";
import { createLogtoAuth } from "../server/logto-auth.js";
import { resolveSessionSecret } from "../server/session.js";
import { createMpAuth } from "./mp-auth.js";
import { createMpBindings } from "./mp-bindings.js";
import { createAppAuth } from "./app-auth.js";

/**
 * Build the deployment's identity resolvers.
 *
 * `dataRoot` holds the mini-program/app binding store. Executors use their own
 * cell root; the router uses a small private directory (the binding store is
 * only read for login routes the router does not serve — token verification
 * itself is stateless).
 */
export async function createIdentity({ dataRoot, env = process.env } = {}) {
  if (!dataRoot) throw new Error("createIdentity: dataRoot is required");

  // Boot-time OIDC discovery. Fails the process on a semantic misconfig and
  // retries transient IdP blips — unchanged from the original inline block.
  const logtoAuth = await createLogtoAuth({
    AUTH_MODE: "logto",
    LOGTO_ENDPOINT: env.LOGTO_ENDPOINT || "",
    LOGTO_APP_ID: env.LOGTO_APP_ID || "",
    LOGTO_APP_SECRET: env.LOGTO_APP_SECRET || "",
    LOGTO_CLIENT_TYPE: env.LOGTO_CLIENT_TYPE || "confidential",
    LOGTO_END_SESSION: env.LOGTO_END_SESSION || "false",
    SESSION_TTL_HRS: env.SESSION_TTL_HRS || "24",
    // Degraded boot (platform-idp-degraded-boot): the gateway is the sole Logto
    // client, so a long IdP outage that used to crash this process now degrades
    // it — login routes 503, every other gateway route serves, and discovery is
    // retried in-process. Cadence overridable via env.
    LOGTO_RETRY_INTERVAL_MS: env.LOGTO_RETRY_INTERVAL_MS || "",
    PAAS_BASE_URL: env.PAAS_BASE_URL || "",
    resolveSessionSecret: () => resolveSessionSecret({ env }),
  });

  // Mini-program account binding: an openid is bound to a Logto account; every
  // launch exchanges a fresh wx.login code for a platform JWT carrying the
  // ACCOUNT identity. Inert until MP_APPID/MP_SECRET/MP_TOKEN_SECRET are set.
  const mpBindings = createMpBindings({ file: path.join(dataRoot, "mp-bindings.json") });
  await mpBindings.load();

  const mpAuth = createMpAuth({
    appid: env.MP_APPID || "",
    mpSecret: env.MP_SECRET || "",
    tokenSecret: env.MP_TOKEN_SECRET || "",
    ttlHours: Number(env.MP_TOKEN_TTL_HOURS || 12),
    codeUrl: env.MP_JS_CODE_URL || "https://api.weixin.qq.com/sns/jscode2session",
    bindings: mpBindings,
    demoMode: ["1", "true", "yes"].includes(String(env.MP_DEMO_MODE || "").toLowerCase()),
  });

  // App device pairing: shares the binding store, bind-code pool and token
  // secret with the mini program; an app token verifies through
  // sessionEligibleToken exactly like an MP token.
  const appAuth = createAppAuth({
    tokenSecret: env.MP_TOKEN_SECRET || "",
    ttlHours: Number(env.MP_TOKEN_TTL_HOURS || 12),
    bindings: mpBindings,
  });

  // A verified Logto browser session (cookie), or a session-eligible
  // mini-program/app Bearer token. Both yield the same `{email, groups}` shape.
  // Steward-kind device tokens are reporting-door only and MUST NOT count as a
  // user session here (add-cell-lifecycle 4.1).
  function resolveUser(req) {
    const cookieUser = logtoAuth.userFromCookie(req.headers.cookie);
    if (cookieUser) return cookieUser;
    const auth = req.headers.authorization;
    if (typeof auth === "string" && auth.startsWith("Bearer ")) {
      const session = appAuth.sessionEligibleToken(auth.slice(7));
      if (session) return session;
    }
    return null;
  }

  return { logtoAuth, mpBindings, mpAuth, appAuth, resolveUser };
}
